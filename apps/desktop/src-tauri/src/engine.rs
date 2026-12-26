//! The engine: a Node process that runs Saturn's code (src/engine). It starts with the first request and again after it
//! ended. One JSON message a line goes each way: `{id, name, args}` in, `{id, result | error}` and `{push}` out.

use std::{
    collections::HashMap,
    io::{self, BufRead, BufReader, Read, Write},
    os::windows::process::CommandExt,
    path::PathBuf,
    process::{ChildStdin, Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
};

use serde::Deserialize;
use serde_json::{Value, json, value::RawValue};
use tauri::{AppHandle, Manager, ipc::Channel};
use tokio::sync::oneshot;

const CREATE_NO_WINDOW: u32 = 0x0800_0000;
/// Enough of the error output to explain why the engine ended.
const MAX_ERROR_LENGTH: usize = 4000;

type Answer = Result<Box<RawValue>, String>;

pub struct Engine {
    node: PathBuf,
    script: PathBuf,
    /// Set while the process runs.
    input: Mutex<Option<ChildStdin>>,
    waiting: Mutex<HashMap<u64, oneshot::Sender<Answer>>>,
    last_id: AtomicU64,
    page: Mutex<Option<Channel<Box<RawValue>>>>,
}

#[derive(Deserialize)]
struct Message<'a> {
    id: Option<u64>,
    #[serde(borrow)]
    result: Option<&'a RawValue>,
    error: Option<String>,
    #[serde(borrow)]
    push: Option<&'a RawValue>,
}

impl Engine {
    pub fn new(app: &AppHandle) -> tauri::Result<Self> {
        let (node, script) = if tauri::is_dev() {
            let built = concat!(env!("CARGO_MANIFEST_DIR"), "/../dist/engine/engine.js");
            ("node".into(), built.into())
        } else {
            let folder = app.path().resource_dir()?.join("engine");
            // Node does not take the extended form of Windows paths for its entry.
            let folder = PathBuf::from(folder.to_string_lossy().trim_start_matches(r"\\?\"));
            (
                folder.join("node.exe"),
                folder.join("app").join("engine.js"),
            )
        };
        Ok(Self {
            node,
            script,
            input: Mutex::default(),
            waiting: Mutex::default(),
            last_id: AtomicU64::new(0),
            page: Mutex::default(),
        })
    }

    pub fn connect(self: &Arc<Self>, page: Channel<Box<RawValue>>) {
        *self.page.lock().unwrap() = Some(page);
        // A page loaded again starts its conversations again.
        if self.input.lock().unwrap().is_some() {
            let _ = self.write(0, "stopAllAgents", &[]);
        }
    }

    pub async fn request(self: &Arc<Self>, name: &str, args: &[Value]) -> Answer {
        let id = self.last_id.fetch_add(1, Ordering::Relaxed) + 1;
        let (sender, answer) = oneshot::channel();
        self.waiting.lock().unwrap().insert(id, sender);
        if let Err(error) = self.write(id, name, args) {
            self.waiting.lock().unwrap().remove(&id);
            return Err(format!("Saturn's engine did not start: {error}"));
        }
        answer
            .await
            .unwrap_or_else(|_| Err("Saturn's engine ended.".into()))
    }

    pub fn push(&self, message: &RawValue) {
        if let Some(page) = &*self.page.lock().unwrap() {
            let _ = page.send(message.to_owned());
        }
    }

    fn write(self: &Arc<Self>, id: u64, name: &str, args: &[Value]) -> io::Result<()> {
        let mut line = serde_json::to_vec(&json!({ "id": id, "name": name, "args": args }))?;
        line.push(b'\n');
        let mut input = self.input.lock().unwrap();
        if input.is_none() {
            *input = Some(self.start()?);
        }
        input.as_mut().expect("just started").write_all(&line)
    }

    fn start(self: &Arc<Self>) -> io::Result<ChildStdin> {
        let mut child = Command::new(&self.node)
            .arg(&self.script)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .creation_flags(CREATE_NO_WINDOW)
            .spawn()?;
        let input = child.stdin.take().expect("piped");
        let output = child.stdout.take().expect("piped");
        let errors = child.stderr.take().expect("piped");
        let errors = thread::spawn(move || read_tail(errors));
        let engine = Arc::clone(self);
        thread::spawn(move || {
            for line in BufReader::new(output).lines().map_while(Result::ok) {
                engine.receive(&line);
            }
            let status = child.wait();
            let errors = errors.join().unwrap_or_default();
            engine.end(match (errors.trim(), status) {
                ("", Ok(status)) => format!("Saturn's engine ended ({status})."),
                ("", Err(error)) => format!("Saturn's engine ended ({error})."),
                (errors, _) => errors.into(),
            });
        });
        Ok(input)
    }

    fn receive(&self, line: &str) {
        let Ok(message) = serde_json::from_str::<Message>(line) else {
            eprintln!("Unexpected line from the engine: {line}");
            return;
        };
        if let Some(push) = message.push {
            return self.push(push);
        }
        let Some(sender) = message
            .id
            .and_then(|id| self.waiting.lock().unwrap().remove(&id))
        else {
            return;
        };
        let _ = sender.send(match message.error {
            Some(error) => Err(error),
            None => Ok(message
                .result
                .map_or_else(|| RawValue::NULL.to_owned(), ToOwned::to_owned)),
        });
    }

    fn end(&self, message: String) {
        *self.input.lock().unwrap() = None;
        for (_, sender) in self.waiting.lock().unwrap().drain() {
            let _ = sender.send(Err(message.clone()));
        }
        let exit = json!({ "kind": "engine_exit", "message": message });
        self.push(&serde_json::value::to_raw_value(&exit).expect("plain JSON"));
    }
}

/// Reads to the end and keeps the last part. In development the output also shows in the terminal.
fn read_tail(mut errors: impl Read) -> String {
    let mut tail = Vec::new();
    let mut buffer = [0; 4096];
    while let Ok(length @ 1..) = errors.read(&mut buffer) {
        if tauri::is_dev() {
            let _ = io::stderr().write_all(&buffer[..length]);
        }
        tail.extend_from_slice(&buffer[..length]);
        tail.drain(..tail.len().saturating_sub(MAX_ERROR_LENGTH));
    }
    String::from_utf8_lossy(&tail).into_owned()
}
