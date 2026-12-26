//! Answers one call for `fake-host.mjs`: the offer as a line of JSON in, the answer as one out, then how loud the
//! caller is each second, until the input ends. No voice service, no microphone, no speaker.
#[path = "../tests/answerer/mod.rs"]
mod answerer;

use std::io::{Read, stdin};
use std::sync::{Arc, Mutex};
use std::time::Duration;

fn main() {
    let mut line = String::new();
    stdin().read_line(&mut line).expect("an offer");
    let offer: String = serde_json::from_str(&line).expect("the offer as a JSON string");
    let heard = Arc::new(Mutex::new(answerer::Heard::default()));
    println!("{}", serde_json::Value::from(answerer::answerer(&offer, heard.clone(), Arc::default())));
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(Duration::from_secs(1));
            let h = heard.lock().unwrap();
            let last = h.loud.iter().rev().take(50).copied().fold(0f32, f32::max);
            println!("{}", serde_json::json!({"connected": h.connected, "bytes": h.bytes, "loud": (last * 1000.).round() / 1000.}));
        }
    });
    let _ = stdin().read_to_end(&mut vec![]);
}
