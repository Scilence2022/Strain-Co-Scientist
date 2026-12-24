# Share an independent project with another workspace

StrainForge AI offers a versioned offline **project share package** (.sfproj), distinct from a single-study exchange (.scs) and a complete managed-project backup (.scsb).

## Export a share package

1. Open **Project Info**, select the project, and choose **Share project (.sfproj)**. Stop/finish any work that prevents collecting a consistent snapshot.
2. Review the base project record, study snapshots, scoped knowledge and bibliography. These can include sensitive information. Optional conversation history, literature attachments and eligible files in managed data/models/exports folders are off by default. Select only the individual files and categories you are permitted to share.
3. Review the checkbox confirming the scope and permissions. Choose **Review package before saving**; the main process prepares the actual package, validates it and shows counts, format version, origin/revision/package IDs, included categories, selected file paths and omissions. Large lists are summarized by an explicit truncation notice. Omission counts describe available categories only; external and unsupported files are not counted. The file chooser appears only after you confirm this preview.
4. Save a new .sfproj file. An existing file is never replaced, even if the OS save dialog suggests replacement. Publication requires a filesystem that supports exclusive hard-link publication; select another location if this fails. Transfer the file yourself using an approved method.

The package is bounded to 100 MiB of decoded content and 10,000 files. File byte totals shown while choosing files are only the selected file bytes, not the total validated package. Files outside the selected, supported managed scope are not automatically included; external files or local-only dependencies may not be available on the receiving computer. Global settings, credentials and other projects are not part of the package. Review the actual contents and permissions before transfer. User-supplied notes, chat and files can contain confidential information; automated exclusion is not a guarantee of absence of sensitive text. The package is **not encrypted**; SHA-256 integrity validation does not authenticate the sender or establish redistributability.

## Import a shared project

Use **Project Info → Import shared project (.sfproj)** and select the received file. The native dialog verifies the exact package and shows a read-only preview before any project registration. It reports related local projects when an origin, revision or package already exists. The user must explicitly confirm an independent copy; for a duplicate, confirm that duplicate copy separately. Then select a parent directory for the new project. The original and existing target projects remain unchanged. Cancel at any dialog to import nothing. Import uses the bytes that were verified and previewed, not a second read of the source file.

After a successful import, a receipt identifies the local project and destination, source package IDs, counts and omissions. The new copy receives local project/record identities and source lineage; historical actions are not automatically executed and model/provider tools are not called during sharing or import. A failed or interrupted import may retain its own marked-incomplete independent directory/project for inspection; it is not a verified completed copy. Review the failure and use the original package to try a separate import, never overwrite another project.

This first workflow is offline local file exchange, not cloud collaboration, automatic synchronization, signing, encryption or a replacement for full backups. Recheck any missing data dependencies and sharing permissions. No file is automatically transmitted.
