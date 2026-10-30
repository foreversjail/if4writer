use std::fs;
use std::path::PathBuf;

#[tauri::command]
fn read_file_bytes(path: String) -> Result<Vec<u8>, String> {
  let pb = PathBuf::from(&path);
  fs::read(&pb).map_err(|e| format!("파일 읽기 실패 ({}): {}", path, e))
}

#[tauri::command]
fn write_file_bytes(path: String, data: Vec<u8>) -> Result<(), String> {
  let pb = PathBuf::from(&path);
  if let Some(parent) = pb.parent() {
    if !parent.as_os_str().is_empty() && !parent.exists() {
      fs::create_dir_all(parent).map_err(|e| format!("폴더 생성 실패: {}", e))?;
    }
  }
  fs::write(&pb, data).map_err(|e| format!("파일 저장 실패 ({}): {}", path, e))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
  tauri::Builder::default()
    .plugin(tauri_plugin_dialog::init())
    .plugin(tauri_plugin_fs::init())
    .invoke_handler(tauri::generate_handler![read_file_bytes, write_file_bytes])
    .setup(|app| {
      if cfg!(debug_assertions) {
        app.handle().plugin(
          tauri_plugin_log::Builder::default()
            .level(log::LevelFilter::Info)
            .build(),
        )?;
      }
      Ok(())
    })
    .run(tauri::generate_context!())
    .expect("error while building tauri application");
}
