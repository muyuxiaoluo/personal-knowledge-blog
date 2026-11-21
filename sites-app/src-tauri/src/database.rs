use sqlx::{pool::PoolConnection, Sqlite, SqlitePool};
use std::collections::HashMap;
use tauri_plugin_sql::{DbInstances, DbPool};

#[cfg(desktop)]
pub(crate) const DATABASE_NAME: &str = "mind-garden.db";
const DATABASE_URL: &str = "sqlite:mind-garden.db";

pub(crate) fn pool(databases: &HashMap<String, DbPool>) -> Option<&SqlitePool> {
    let DbPool::Sqlite(pool) = databases.get(DATABASE_URL)?;
    Some(pool)
}

pub(crate) async fn acquire(
    databases: &DbInstances,
) -> Result<Option<PoolConnection<Sqlite>>, sqlx::Error> {
    let databases = databases.0.read().await;
    let Some(pool) = pool(&databases) else {
        return Ok(None);
    };
    match pool.acquire().await {
        Ok(connection) => Ok(Some(connection)),
        Err(sqlx::Error::PoolClosed) => Ok(None),
        Err(error) => Err(error),
    }
}
