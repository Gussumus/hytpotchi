//! Core engine utilities

pub mod archive;
pub mod diskgate;
pub mod hedge;
pub mod http;
pub mod mirror;
pub mod netif;
pub mod online;
pub mod pace;
pub mod paths;
pub mod prefs;
pub mod proxy;
pub mod route;
pub mod safepath;
pub mod selfupdate;
pub mod settings;

pub use paths::{app_dir, instances_dir, java_dir, cache_dir, temp_dir};
pub use safepath::{safe_join, safe_child, safe_file_name};
pub use http::HttpClient;
pub use archive::{extract_zip, extract_tar_gz, extract_zstd};
pub use selfupdate::{SelfUpdater, UpdateManifest};
