//! Сборки (instances): хранение, импорт, экспорт

pub mod export;
pub mod imports;
pub mod memory;
pub mod share;
pub mod shortcuts;
pub mod store;
pub mod studio;
pub mod trash;
pub mod studio_history;

pub use store::{Instance, InstancePatch};
pub mod world_copy;
