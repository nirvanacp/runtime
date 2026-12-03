//! Local servelets: an applet's backend, a wasm module that runs on the phone.
//!
//! A servelet is its `servelet.json` id plus the SHA-256 of its module. Every applet that bundles
//! the same servelet shares one running instance and one SQLite database, at
//! `<files>/servelets/_shared/<id>/<sha256>/data.sqlite3`; `_` is not allowed in an applet id, so
//! the folder cannot meet an applet's. A different module is a different servelet, with its own
//! instance and database. Each request carries the requesting applet's id as its `caller`, so the
//! servelet can keep each applet's data to that applet.
//!
//! One worker thread, `genesis-servelet`, owns every running servelet. It opens one at its first
//! request, compiles each module once, and answers a job with the JSON of a `ServiceResponse` or
//! `ServiceFailed` shell event, which the shell relays back to `dispatch`, so a local reply
//! finishes the operation the same way a remote one does.
//!
//! Earlier versions kept one database per applet at `<files>/servelets/<applet>/<service>/`. The
//! first request of an applet to a servelet whose shared database does not exist yet moves that
//! applet's old database into its place. Old databases of other applets stay where they are; the
//! worker logs each once.
use crate::sink::{EventSink, Logger, deliver};
use genesis_contracts::{ErrorCode, ShellEvent};
use genesis_servelet_runtime::{Compiled, Failure, Level, Limits, Request, Servelet};
use std::{
    collections::{BTreeMap, BTreeSet},
    panic::{AssertUnwindSafe, catch_unwind},
    path::{Path, PathBuf},
    sync::{
        Arc, Mutex, OnceLock,
        mpsc::{Sender, channel},
    },
    time::Instant,
};

/// Requests waiting for the worker, at most; one more is refused with `QuotaExceeded`.
const QUEUED_MAX: usize = 64;
/// Requests of one applet waiting for the worker, at most, so one applet cannot fill the queue.
const QUEUED_PER_APPLET_MAX: usize = 32;
/// Running servelets kept open; opening another drops the least recently used.
const INSTANCES_MAX: usize = 3;
/// Compiled modules kept; compiling another drops the least recently used.
const MODULES_MAX: usize = 3;
/// The folder of the shared databases inside the worker's root.
const SHARED: &str = "_shared";
/// The method of the host's erase request: the servelet deletes the caller's data. Applets cannot
/// send it, because `services::route` takes only the HTTP methods.
const ERASE: &str = "ERASE";

/// A local service of an installed revision, read from its `servelets/<service>/servelet.json`.
#[derive(Clone, Debug)]
pub struct LocalServelet {
    /// The servelet's own id from `servelet.json`, which may differ from the service id.
    pub id: String,
    pub wasm: PathBuf,
    pub sha256: String,
}

impl LocalServelet {
    /// The same servelet: the same id and module.
    pub fn same(&self, other: &LocalServelet) -> bool {
        self.id == other.id && self.sha256 == other.sha256
    }

    fn name(&self) -> String {
        format!("{}@{}", self.id, &self.sha256[..8.min(self.sha256.len())])
    }

    fn directory(&self, root: &Path) -> PathBuf {
        root.join(SHARED).join(&self.id).join(&self.sha256)
    }
}

pub struct ServeletJob {
    pub request_id: u64,
    pub applet_id: String,
    pub service_id: String,
    pub servelet: LocalServelet,
    pub request: Request,
}

/// One applet's servelet that `erase_applet` clears.
pub struct ErasedServelet {
    pub servelet: LocalServelet,
    /// Another installed applet bundles the same servelet, so only this applet's data goes.
    pub shared: bool,
}

enum Message {
    /// A request, with the applet's generation when it was queued.
    Handle(ServeletJob, u64),
    /// The applet stopped using its servelets; one no applet uses any more stops.
    Drop(String),
    /// Deletes the applet's data in its servelets and its databases from earlier versions.
    Erase(String, Vec<ErasedServelet>),
    /// A servelet no installed applet bundles any more. Its database moves to `to` when nothing
    /// is there yet, so an update keeps its data; without `to` it is deleted.
    Retire { from: LocalServelet, to: Option<LocalServelet> },
}

struct Instance {
    servelet_ref: LocalServelet,
    /// The applets that sent it requests since they last closed.
    users: BTreeSet<String>,
    servelet: Servelet,
}

#[derive(Default)]
struct Applet {
    /// Raised when the applet closes or its data is erased; older queued requests are skipped.
    generation: u64,
    queued: usize,
}

// Process lifetime, like the storage worker. Control messages are never refused, so the channel
// is unbounded and `APPLETS` bounds the requests alone.
static MESSAGES: OnceLock<Sender<Message>> = OnceLock::new();
static APPLETS: Mutex<BTreeMap<String, Applet>> = Mutex::new(BTreeMap::new());

fn applets() -> std::sync::MutexGuard<'static, BTreeMap<String, Applet>> {
    APPLETS.lock().unwrap_or_else(|e| e.into_inner())
}

pub fn initialized() -> bool {
    MESSAGES.get().is_some()
}

pub fn start(root: PathBuf, sink: Arc<dyn EventSink>, logger: Arc<dyn Logger>) -> Result<(), String> {
    if initialized() {
        return Ok(());
    }
    let (sender, receiver) = channel::<Message>();
    std::thread::Builder::new()
        .name("genesis-servelet".into())
        .spawn(move || {
            let mut worker = Worker { root, logger, instances: Vec::new(), modules: Vec::new(), legacy_logged: BTreeSet::new() };
            for message in receiver {
                match message {
                    Message::Handle(job, generation) => {
                        let current = {
                            let mut applets = applets();
                            let applet = applets.entry(job.applet_id.clone()).or_default();
                            applet.queued = applet.queued.saturating_sub(1);
                            applet.generation
                        };
                        let event = if current != generation {
                            failed(job.request_id, ErrorCode::Retired, format!("The applet closed before servelet {} answered", job.service_id))
                        } else {
                            catch_unwind(AssertUnwindSafe(|| worker.handle(&job))).unwrap_or_else(|_| {
                                worker.close(&job.servelet);
                                failed(job.request_id, ErrorCode::ServiceFailure, format!("Servelet {} failed", job.service_id))
                            })
                        };
                        deliver(&*sink, &event);
                    }
                    Message::Drop(applet_id) => worker.drop_applet(&applet_id),
                    Message::Erase(applet_id, servelets) => {
                        if catch_unwind(AssertUnwindSafe(|| worker.erase(&applet_id, &servelets))).is_err() {
                            worker.log(Level::Error, &format!("erasing the servelet data of {applet_id} failed"));
                        }
                    }
                    Message::Retire { from, to } => worker.retire(&from, to.as_ref()),
                }
            }
        })
        .map_err(|e| e.to_string())?;
    MESSAGES.set(sender).map_err(|_| "Servelet worker already configured".into())
}

/// Queues a request; false when the queue is full or the worker never started.
pub fn submit(job: ServeletJob) -> bool {
    let Some(messages) = MESSAGES.get() else { return false };
    let generation = {
        let mut applets = applets();
        if applets.values().map(|a| a.queued).sum::<usize>() >= QUEUED_MAX {
            return false;
        }
        let applet = applets.entry(job.applet_id.clone()).or_default();
        if applet.queued >= QUEUED_PER_APPLET_MAX {
            return false;
        }
        applet.queued += 1;
        applet.generation
    };
    let applet_id = job.applet_id.clone();
    let sent = messages.send(Message::Handle(job, generation)).is_ok();
    if !sent && let Some(applet) = applets().get_mut(&applet_id) {
        applet.queued = applet.queued.saturating_sub(1);
    }
    sent
}

/// Skips the applet's queued requests from now on.
fn cancel_queued(applet_id: &str) {
    let mut applets = applets();
    let applet = applets.entry(applet_id.into()).or_default();
    applet.generation += 1;
}

/// The applet closed or changed: its queued requests are skipped, and a servelet that no other
/// open applet uses stops. The next request opens it again.
pub fn drop_applet(applet_id: &str) {
    cancel_queued(applet_id);
    if let Some(messages) = MESSAGES.get() {
        let _ = messages.send(Message::Drop(applet_id.into()));
    }
}

/// Skips the applet's queued requests and deletes its servelet data: a servelet only this applet
/// bundles loses its database, a shared one deletes the applet's data on request.
pub fn erase_applet(applet_id: &str, servelets: Vec<ErasedServelet>) {
    cancel_queued(applet_id);
    if let Some(messages) = MESSAGES.get() {
        let _ = messages.send(Message::Erase(applet_id.into(), servelets));
    }
}

/// `from` is no longer bundled by any installed applet; see `Message::Retire`.
pub fn retire(from: LocalServelet, to: Option<LocalServelet>) {
    if let Some(messages) = MESSAGES.get() {
        let _ = messages.send(Message::Retire { from, to });
    }
}

struct Worker {
    root: PathBuf,
    logger: Arc<dyn Logger>,
    /// Most recently used last.
    instances: Vec<Instance>,
    /// By module SHA-256, most recently used last.
    modules: Vec<(String, Compiled)>,
    /// Old per-applet databases already reported as left behind.
    legacy_logged: BTreeSet<PathBuf>,
}

impl Worker {
    fn log(&self, level: Level, line: &str) {
        self.logger.servelet_line(level, line);
    }

    fn handle(&mut self, job: &ServeletJob) -> ShellEvent {
        let started = Instant::now();
        self.adopt_legacy(job);
        let index = match self.instance(&job.servelet) {
            Ok(index) => index,
            Err(failure) => {
                self.log(Level::Error, &format!("{} for {}/{}: {failure}", job.servelet.name(), job.applet_id, job.service_id));
                return failure_event(job, failure);
            }
        };
        self.instances[index].users.insert(job.applet_id.clone());
        let opened = started.elapsed();
        let result = self.instances[index].servelet.handle(&job.request);
        let outcome = match &result {
            Ok(response) => response.status.to_string(),
            Err(failure) => failure.to_string(),
        };
        self.log(
            Level::Debug,
            &format!(
                "{} for {}/{} {} {} {outcome} in {} ms (open {} ms)",
                job.servelet.name(),
                job.applet_id,
                job.service_id,
                job.request.method,
                job.request.path,
                started.elapsed().as_millis(),
                opened.as_millis()
            ),
        );
        match result {
            Ok(response) => ShellEvent::ServiceResponse { request_id: job.request_id, status: response.status, body: response.body },
            Err(failure) => {
                // A trapped or stopped module may have left its memory in any state.
                if matches!(failure, Failure::Trap(_) | Failure::Deadline) {
                    self.instances.remove(index);
                }
                failure_event(job, failure)
            }
        }
    }

    /// The running instance of the servelet, opened when missing.
    fn instance(&mut self, servelet: &LocalServelet) -> Result<usize, Failure> {
        if let Some(index) = self.instances.iter().position(|i| i.servelet_ref.same(servelet)) {
            let instance = self.instances.remove(index);
            self.instances.push(instance);
            return Ok(self.instances.len() - 1);
        }
        if self.instances.len() >= INSTANCES_MAX {
            self.instances.remove(0);
        }
        let compiled = self.compiled(servelet)?;
        let directory = servelet.directory(&self.root);
        std::fs::create_dir_all(&directory)
            .map_err(|e| Failure::Unavailable(format!("cannot create its data directory: {e}")))?;
        let name = servelet.name();
        let logger = self.logger.clone();
        let lines = Box::new(move |level: Level, line: &str| logger.servelet_line(level, &format!("{name}: {line}")));
        let opened = Servelet::open_compiled(&compiled, &directory.join("data.sqlite3"), Limits::default(), lines)?;
        self.instances.push(Instance { servelet_ref: servelet.clone(), users: BTreeSet::new(), servelet: opened });
        Ok(self.instances.len() - 1)
    }

    /// The compiled module, compiled at its first use.
    fn compiled(&mut self, servelet: &LocalServelet) -> Result<Compiled, Failure> {
        if let Some(index) = self.modules.iter().position(|(sha256, _)| *sha256 == servelet.sha256) {
            let module = self.modules.remove(index);
            let compiled = module.1.clone();
            self.modules.push(module);
            return Ok(compiled);
        }
        let wasm = std::fs::read(&servelet.wasm).map_err(|e| Failure::Unavailable(format!("cannot read the module: {e}")))?;
        let compiled = Compiled::new(&wasm)?;
        if self.modules.len() >= MODULES_MAX {
            self.modules.remove(0);
        }
        self.modules.push((servelet.sha256.clone(), compiled.clone()));
        Ok(compiled)
    }

    /// Moves the applet's database from earlier versions into the shared place when that is
    /// still empty; otherwise reports it once and leaves it.
    fn adopt_legacy(&mut self, job: &ServeletJob) {
        let legacy = self.root.join(&job.applet_id).join(&job.service_id);
        let old = legacy.join("data.sqlite3");
        if !old.is_file() || self.instances.iter().any(|i| i.servelet_ref.same(&job.servelet)) {
            return;
        }
        let directory = job.servelet.directory(&self.root);
        let new = directory.join("data.sqlite3");
        if new.exists() {
            if self.legacy_logged.insert(old.clone()) {
                self.log(
                    Level::Warn,
                    &format!(
                        "{}: the old database of {}/{} stays at {} because the shared one already exists",
                        job.servelet.name(),
                        job.applet_id,
                        job.service_id,
                        old.display()
                    ),
                );
            }
            return;
        }
        let moved = std::fs::create_dir_all(&directory).and_then(|()| {
            for suffix in ["", "-wal", "-shm"] {
                let from = legacy.join(format!("data.sqlite3{suffix}"));
                if from.exists() {
                    std::fs::rename(&from, directory.join(format!("data.sqlite3{suffix}")))?;
                }
            }
            Ok(())
        });
        match moved {
            Ok(()) => {
                let _ = std::fs::remove_dir(&legacy);
                let _ = std::fs::remove_dir(self.root.join(&job.applet_id));
                self.log(Level::Info, &format!("{}: moved the database of {}/{} to the shared one", job.servelet.name(), job.applet_id, job.service_id));
            }
            Err(e) => self.log(Level::Error, &format!("{}: cannot move the database of {}/{}: {e}", job.servelet.name(), job.applet_id, job.service_id)),
        }
    }

    fn close(&mut self, servelet: &LocalServelet) {
        self.instances.retain(|i| !i.servelet_ref.same(servelet));
    }

    fn drop_applet(&mut self, applet_id: &str) {
        for instance in &mut self.instances {
            instance.users.remove(applet_id);
        }
        self.instances.retain(|i| !i.users.is_empty());
    }

    fn erase(&mut self, applet_id: &str, servelets: &[ErasedServelet]) {
        self.drop_applet(applet_id);
        for erased in servelets {
            let servelet = &erased.servelet;
            let directory = servelet.directory(&self.root);
            if !erased.shared {
                self.close(servelet);
                if let Err(e) = remove_dir(&directory) {
                    self.log(Level::Error, &format!("{}: cannot delete its database: {e}", servelet.name()));
                }
                continue;
            }
            if !directory.join("data.sqlite3").exists() {
                continue;
            }
            let request = Request { method: ERASE.into(), path: "/".into(), body: None, caller: applet_id.into() };
            let result = self.instance(servelet).and_then(|index| {
                let result = self.instances[index].servelet.handle(&request);
                if self.instances[index].users.is_empty() || result.is_err() {
                    self.instances.remove(index);
                }
                result
            });
            match result {
                Ok(response) if (200..300).contains(&response.status) => {
                    self.log(Level::Info, &format!("{}: erased the data of {applet_id}", servelet.name()));
                }
                Ok(response) => self.log(
                    Level::Error,
                    &format!("{}: kept the data of {applet_id}; the servelet answered {} to {ERASE}", servelet.name(), response.status),
                ),
                Err(failure) => self.log(Level::Error, &format!("{}: kept the data of {applet_id}: {failure}", servelet.name())),
            }
        }
        if let Err(e) = remove_dir(&self.root.join(applet_id)) {
            self.log(Level::Error, &format!("cannot delete the old servelet databases of {applet_id}: {e}"));
        }
    }

    fn retire(&mut self, from: &LocalServelet, to: Option<&LocalServelet>) {
        self.close(from);
        let old = from.directory(&self.root);
        if !old.exists() {
            return;
        }
        let Some(to) = to else {
            if let Err(e) = remove_dir(&old) {
                self.log(Level::Error, &format!("{}: cannot delete its database: {e}", from.name()));
            }
            return;
        };
        let new = to.directory(&self.root);
        if new.exists() {
            self.log(Level::Warn, &format!("{}: kept its database at {}; {} already has one", from.name(), old.display(), to.name()));
            return;
        }
        match std::fs::rename(&old, &new) {
            Ok(()) => self.log(Level::Info, &format!("{}: its database moved to {}", from.name(), to.name())),
            Err(e) => self.log(Level::Error, &format!("{}: cannot move its database to {}: {e}", from.name(), to.name())),
        }
    }
}

fn remove_dir(directory: &Path) -> std::io::Result<()> {
    match std::fs::remove_dir_all(directory) {
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        other => other,
    }
}

fn failure_event(job: &ServeletJob, failure: Failure) -> ShellEvent {
    let service = &job.service_id;
    let (code, message) = match failure {
        Failure::Unavailable(reason) => (ErrorCode::ServiceFailure, format!("Servelet {service} is unavailable: {reason}")),
        Failure::Trap(reason) => (ErrorCode::ServiceFailure, format!("Servelet {service} failed: {reason}")),
        Failure::Deadline => (ErrorCode::Deadline, format!("Servelet {service} took too long to answer")),
        Failure::TooLarge(reason) => (ErrorCode::MessageTooLarge, format!("Servelet {service}: {reason}")),
    };
    failed(job.request_id, code, message)
}

fn failed(request_id: u64, code: ErrorCode, message: String) -> ShellEvent {
    ShellEvent::ServiceFailed { request_id, code, message }
}
