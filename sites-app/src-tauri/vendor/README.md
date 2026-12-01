# Tao 0.37.3

This is the crates.io source for Tao 0.37.3 (crate SHA-256 `02ca9c0ce2a2fd70dc4ef4449ca5e8d30e6fa0db111cd8008594602a06a68371`), with fixes in the Windows event loop and runner.

- The Windows paint re-entry fix from [Tao PR #1410](https://github.com/tauri-apps/tao/pull/1410) addresses a panic observed while the workbench was idle. When a nested `WM_PAINT` arrives during a paint flush, the outer flush completes the redraw and processes control flow.
- The Windows thread event target releases its window data after the outermost callback returns. A nested `WM_NCDESTROY` clears the window's pointer immediately, and callbacks already running retain access to the data until they return.
- `EventLoopWindowTarget` owns its runner through `Arc`. Tauri's Wry dispatcher clones and drops window targets across threads when cloning `AppHandle`; atomic reference counting prevents the races seen in `Rc::inc_strong` and the associated heap corruption. Runner state remains confined to the event-loop thread.

Remove the local Cargo patch when the Tauri runtime can use a Tao release that includes all three fixes.

# SQLx SQLite 0.8.6

The local copy is based on the crates.io archive with SHA-256 `c2d12fe70b2c1b4401038055f90f151b78208de1f9f89a7dbfd41587a10c3eea`. On Windows, both the app and the Tauri SQL plugin use serialized connections and disable the prepared-statement cache. The crash dump showed heap corruption during the finalization of cached statements in the SQLite connection worker. Reassess these defaults when updating SQLx or the bundled SQLite.

# Tauri SQL 2.4.0

The local copy is based on the crates.io archive with SHA-256 `cbbdb4f17a7984ef0aa425b11e543a44d11f2fddbdee3fc61970091f8adfb914`. The SQLite pool keeps one connection without age or idle rotation. Repeated loads of an open database reuse its pool. The workbench uses this pool for frontend queries, native transactions, reminders, Asaba tool queries, and live backups. Backup restore closes it before replacing the database file.
