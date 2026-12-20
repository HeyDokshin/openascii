//! OpenASCII desktop app: one window showing the web build (`../dist`). The game itself is the page;
//! the window's own file-drop handling is off (`dragDropEnabled: false`), so a dropped mod zip reaches
//! the page's HTML5 drop handler.

fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("OpenASCII failed to start");
}
