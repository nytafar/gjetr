//! apps/ui's pages in WebKitGTK: served at `gjetr://app/`, with `window.gjetrBridge` as in the other shells
//! (ios/App/Sources/PageWebView.swift).
use std::path::PathBuf;

use gtk::prelude::*;
use gtk::{gdk, gio, glib};
use webkit6::prelude::*;

const BRIDGE: &str = "(() => {
  // For what a pointer wants smaller than a finger (ui.css knows a desktop by this name).
  document.documentElement.dataset.platform = 'mac';
  const to = window.webkit.messageHandlers.gjetrBridge;
  window.gjetrBridge = { postMessage(s) { to.postMessage(String(s)); }, onmessage: null };
})();";

/// Where the pages ask for a session's images.
const IMAGES: &str = "/gjetr-image/";

/// What the pages share: where they come from, and one web process.
/// Answers a request for one of a session's images ([`crate::images`]).
pub type ImageOf = Box<dyn Fn(webkit6::URISchemeRequest)>;

pub struct Pages {
    ctx: webkit6::WebContext,
    session: webkit6::NetworkSession,
    settings: webkit6::Settings,
    /// Whether a page may have the microphone now: a call has it for itself.
    mic: std::rc::Rc<dyn Fn() -> bool>,
    first: std::cell::RefCell<Option<webkit6::WebView>>,
    share: bool,
}

/// Where the pages are: said outright, beside the program as it is installed, or as they are built here.
pub fn root() -> PathBuf {
    let said = std::env::var_os("GJETR_PAGES").map(PathBuf::from);
    let installed = std::env::current_exe().ok().and_then(|e| Some(e.parent()?.parent()?.join("share/gjetr/pages")));
    let built = Some(PathBuf::from(concat!(env!("CARGO_MANIFEST_DIR"), "/../dist")));
    let found = [said, installed, built].into_iter().flatten().find(|d| d.join("native.html").is_file());
    found.and_then(|d| d.canonicalize().ok()).expect("no pages: build them first (node apps/desktop/pages/build.mjs)")
}

fn mime(file: &std::path::Path) -> &'static str {
    match file.extension().and_then(|e| e.to_str()) {
        Some("html") => "text/html",
        Some("js") => "text/javascript",
        Some("css") => "text/css",
        Some("woff2") => "font/woff2",
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("wasm") => "application/wasm",
        Some("json" | "map") => "application/json",
        _ => "application/octet-stream",
    }
}

impl Pages {
    pub fn new(share: bool, image: ImageOf, mic: std::rc::Rc<dyn Fn() -> bool>) -> Pages {
        let ctx = webkit6::WebContext::new();
        // What the pages remember (the voice, a draft) is this app's own, and is there the next time.
        let own = |dir: PathBuf| dir.join(glib::prgname().unwrap_or_else(|| "gjetr".into())).to_string_lossy().into_owned();
        let session = webkit6::NetworkSession::new(Some(&own(glib::user_data_dir())), Some(&own(glib::user_cache_dir())));
        let settings = webkit6::Settings::new();
        settings.set_enable_media_stream(true);
        // An answer is read aloud when it comes, without a click.
        settings.set_media_playback_requires_user_gesture(false);
        settings.set_enable_write_console_messages_to_stdout(std::env::var_os("GJETR_LOG").is_some());
        // For trying dictation where nobody speaks.
        settings.set_enable_mock_capture_devices(std::env::var_os("GJETR_MOCK_MIC").is_some());
        let root = root();
        ctx.register_uri_scheme("gjetr", move |req| {
            let path = req.path().unwrap_or_default();
            if path.starts_with(IMAGES) {
                return image(req.clone());
            }
            let file = root.join(path.trim_start_matches('/')).canonicalize().ok().filter(|f| f.starts_with(&root));
            let Some((file, body)) = file.and_then(|f| Some((f.clone(), std::fs::read(f).ok()?))) else {
                return req.finish_error(&mut glib::Error::new(gio::IOErrorEnum::NotFound, &path));
            };
            let len = body.len() as i64;
            req.finish(&gio::MemoryInputStream::from_bytes(&glib::Bytes::from_owned(body)), len, Some(mime(&file)));
        });
        if let Some(s) = ctx.security_manager() {
            s.register_uri_scheme_as_secure("gjetr");
            s.register_uri_scheme_as_cors_enabled("gjetr");
        }
        Pages { ctx, session, settings, mic, first: Default::default(), share }
    }

    /// Opens `path`. `said` hears what the page posts; without it the page has no bridge and shows its gallery.
    /// `sheet` is a theme no bundled sheet has, there before the first paint and the page's to change after it.
    pub fn open(&self, path: &str, background: gdk::RGBA, sheet: Option<&str>, said: Option<Box<dyn Fn(String)>>) -> webkit6::WebView {
        let ucm = webkit6::UserContentManager::new();
        let (start, top) = (webkit6::UserScriptInjectionTime::Start, webkit6::UserContentInjectedFrames::TopFrame);
        if let Some(css) = sheet {
            let js = format!(
                "(() => {{ const s = document.createElement('style'); s.id = 'gj-host-theme'; s.textContent = {}; (document.head ?? document.documentElement).append(s); }})()",
                serde_json::json!(css)
            );
            ucm.add_script(&webkit6::UserScript::new(&js, top, start, &["gjetr://app/*"], &[]));
        }
        if let Some(said) = said {
            ucm.register_script_message_handler("gjetrBridge", None);
            ucm.connect_script_message_received(Some("gjetrBridge"), move |_, v| said(v.to_str().into()));
            ucm.add_script(&webkit6::UserScript::new(BRIDGE, top, start, &["gjetr://app/*"], &[]));
        }
        let sound = webkit6::WebsitePolicies::builder().autoplay(webkit6::AutoplayPolicy::Allow).build();
        let b = webkit6::WebView::builder().user_content_manager(&ucm).settings(&self.settings).website_policies(&sound);
        let b = b.hexpand(true).vexpand(true);
        let first = self.first.borrow().clone().filter(|_| self.share);
        let v = match &first {
            Some(f) => b.related_view(f).build(),
            None => b.web_context(&self.ctx).network_session(&self.session).build(),
        };
        if first.is_none() {
            *self.first.borrow_mut() = Some(v.clone());
        }
        v.set_background_color(&background);
        // Only our own pages are in here, and of all they could ask for they get the microphone.
        let mic = self.mic.clone();
        v.connect_permission_request(move |_, r| {
            let sound = r
                .downcast_ref::<webkit6::UserMediaPermissionRequest>()
                .is_some_and(|m| m.is_for_audio_device() && !m.is_for_video_device());
            if sound && mic() {
                r.allow()
            } else {
                r.deny()
            }
            true
        });
        let mic = self.mic.clone();
        v.connect_query_permission_state(move |_, q| {
            let yes = q.name().as_deref() == Some("microphone") && mic();
            q.finish(if yes { webkit6::PermissionState::Granted } else { webkit6::PermissionState::Denied });
            true
        });
        // Nothing but our own pages loads in here; a link elsewhere is for the browser.
        v.connect_decide_policy(|_, d, kind| {
            let Some(uri) = d.downcast_ref::<webkit6::NavigationPolicyDecision>().and_then(|n| n.navigation_action()?.request()?.uri())
            else {
                return false;
            };
            if uri.starts_with("gjetr://app/") || uri.starts_with("about:") {
                return false;
            }
            d.ignore();
            if matches!(kind, webkit6::PolicyDecisionType::NavigationAction | webkit6::PolicyDecisionType::NewWindowAction)
                && uri.starts_with("http")
                && d.downcast_ref::<webkit6::NavigationPolicyDecision>()
                    .and_then(|n| n.navigation_action())
                    .is_some_and(|a| a.is_user_gesture())
            {
                gio::AppInfo::launch_default_for_uri(&uri, gio::AppLaunchContext::NONE).ok();
            }
            true
        });
        v.load_uri(&format!("gjetr://app/{path}"));
        v
    }
}

/// Takes the microphone from a page that has it.
pub fn hush(v: &webkit6::WebView) {
    if v.microphone_capture_state() != webkit6::MediaCaptureState::None {
        v.set_microphone_capture_state(webkit6::MediaCaptureState::None);
    }
}

/// A message to the page's `gjetrBridge.onmessage`.
pub fn post(v: &webkit6::WebView, text: &str) {
    let args = glib::VariantDict::new(None);
    args.insert("m", text);
    let js = "const b = window.gjetrBridge; if (b && b.onmessage) b.onmessage({ data: m });";
    v.call_async_javascript_function(js, Some(&args.end()), None, None, gio::Cancellable::NONE, |r| {
        if let Err(e) = r {
            eprintln!("page: {e}");
        }
    });
}

pub fn when_loaded(v: &webkit6::WebView, f: impl Fn(&webkit6::WebView) + 'static) {
    v.connect_load_changed(move |v, e| {
        if e == webkit6::LoadEvent::Finished {
            f(v);
        }
    });
}

/// Runs a script in a page.
pub fn run(v: &webkit6::WebView, js: &str) {
    v.call_async_javascript_function(js, None, None, None, gio::Cancellable::NONE, |_| {});
}

// The session page has no words for these yet: its class names are used, as on the Mac (MacCommands.swift).
/// Starts and ends dictation in the prompt box.
pub const DICTATE: &str = "document.querySelector('.herdr-voice-mic')?.click();";
/// Reads the last answer aloud; again pauses.
pub const READ_ALOUD: &str = "
  const buttons = [...document.querySelectorAll('.herdr-read-aloud:not(.herdr-is-hidden)')];
  (buttons.find((b) => b.classList.contains('is-active')) ?? buttons.at(-1))?.querySelector('.herdr-read-aloud-play')?.click();";
/// Back in the prompt box when a question had its place. Never the other way: somebody typing when a question comes
/// would press its button with the next space.
pub const FOLLOW_PROMPT: &str = "
  setTimeout(() => {
    const box = document.querySelector('textarea.herdr-native-prompt-input');
    if (document.activeElement === document.body && box && !box.disabled && box.getClientRects().length > 0) box.focus();
  }, 400);";

/// Puts the keyboard in the session page's box, or at the question it waits on, once it is there. The page has
/// no word for this yet, so its class names are used, as on the Mac (MacCommands.swift).
pub fn focus_prompt(v: &webkit6::WebView) {
    v.grab_focus();
    // A timer, not an await: WebKitGTK drops the promise of a function that waits.
    let js = "
      const shown = (e) => e && !e.disabled && e.getClientRects().length > 0;
      const from = document.activeElement;
      let left = 100;
      const seek = () => {
        // The reader has gone somewhere else meanwhile, or it is not coming.
        if (left-- === 0 || (document.activeElement !== from && document.activeElement !== document.body)) return true;
        const ready = document.documentElement.dataset.ready === '1';
        const at = ready && [document.querySelector('textarea.herdr-native-prompt-input'), ...document.querySelectorAll('.herdr-native-waiting-action, .herdr-native-waiting textarea')].find(shown);
        at?.focus({ focusVisible: true });
        return !!at;
      };
      if (!seek()) { const t = setInterval(() => { if (seek()) clearInterval(t); }, 50); }";
    v.call_async_javascript_function(js, None, None, None, gio::Cancellable::NONE, |_| {});
}
