# Project backup and recovery

A study exchange (.scs) and a complete managed-project backup (.scsb) are different formats. An existing .scs remains compatible with study import and export; it contains one study's snapshots and bibliography/knowledge, not sibling studies, attachment files or chat.

Use **Project Info → Complete project backup (.scsb)** for a project with an independent project folder. Pause running studies and wait for active chat requests to finish. The backup includes:

- Project metadata, all registered study snapshots (including parent/child relationships), and project-level strain/plasmid registries.
- Regular files in the managed `studies/`, `literature/`, `knowledge/`, `models/`, `data/`, and `exports/` folders, including binary literature attachments.
- Project-owned archived and current conversations, including historical workspace conversations explicitly attributed to this project.

The backup does not contain application settings, credential storage, the workspace database, shared knowledge, or other projects. It is **not encrypted**: do not share it as an ordinary study exchange. User-supplied files in managed folders and project chat may themselves contain confidential data. Move custom project assets into a managed directory before backup; unexpected root files, directory/file links, missing referenced attachments, mixed-project conversations, stale snapshots and size limit violations are reported rather than silently discarded. Unowned workspace conversations and empty custom directories are not included. Legacy studies without independent project folders still use .scs exchange. Current format limit: 100 MiB decoded payload or 10,000 files (including the chat record).

Choose the new .scsb file in **Restore project backup**. The application verifies the manifest hash, individual file lengths and SHA-256 digests, study/attachment consistency and scoped chat history, then displays the title, timestamp and counts before any project is created. Cancel to leave all projects untouched. Checksums detect corruption, not the identity of an archive author. Only restore files you trust.

Confirm and select a **parent folder**; a new uniquely named, independent project directory is created there. Existing files and projects are never overwritten. Identifiers that are global in the local database (project, study, project knowledge and conversation/message IDs) are rebased, preserving ordinary record references, so the original and copy can be open side-by-side. Historical pending chat proposals are dismissed and interrupted tasks/chats are not automatically resumed. The database search index is rebuilt by normal project attachment. On restore failure the incomplete copy is removed; if cleanup itself fails, the error identifies its isolated directory for manual recovery.

Do not edit project files from external programs during backup. The format is a bounded JSON package, not a general filesystem snapshot, encrypted vault or replacement for system-level backup of global settings and other projects.
