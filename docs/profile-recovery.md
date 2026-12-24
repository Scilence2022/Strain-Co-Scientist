# Recovering the application data profile after the rename

Strain Co-Scientist was renamed to StrainForge AI. Electron derives the
application-data directory from the application name; source launches and
packaged releases can use different names.

Before opening its store or acquiring the single-instance lock, StrainForge AI
checks the four known profile names directly under Electron's application-data
directory:

- `strain-co-scientist` (old source launch)
- `Strain Co-Scientist` (old installed release)
- `strainforge-ai` (new source launch)
- `StrainForge AI` (new installed release)

An existing `data` directory, including an empty or partially initialized one,
counts as a profile. If just one exists, the application opens it in place
on every launch. It does not copy, move, or merge any files. A fresh installation
uses Electron's normal profile path. An intentional custom Electron user-data
directory is not redirected to the user's ordinary profile.

This avoids copying a live SQLite database and its WAL, losing registry
references to existing external project folders, or attempting to re-encrypt
OS-keychain ciphertext. Existing projects retain their original folder paths.
The default location for newly created projects is still the configured
workspace root or `Documents/StrainForgeAI`. Existing
`Documents/StrainCoScientist` directories are not relocated. Credentials remain
encrypted in their original files; the renamed application may require
re-entering credentials if the OS keychain cannot decrypt them.

## If startup reports multiple profiles or an unreadable location

1. Close **all** old and new application instances. Do not delete an apparently
   empty profile or move individual database files.
2. Back up the complete profile directories listed in the startup error,
   including all files in each `data` directory and any externally stored
   project folders. Verify that the backups are complete before proceeding.
3. To intentionally open one existing profile independently, launch the
   application with the following argument (replace the value with the exact
   absolute path shown in the error):

   ```
   --strainforge-profile="/absolute/path/to/Strain Co-Scientist"
   ```

   For example, on a macOS installation in Applications, invoke
   `"/Applications/StrainForge AI.app/Contents/MacOS/StrainForge AI" --strainforge-profile="/absolute/path/to/Strain Co-Scientist"`
   from Terminal, adjusting both paths to match the installation and profile.
   For a source build use
   `npx electron out/main/index.js --strainforge-profile="/absolute/path/to/Strain Co-Scientist"`.
   Repeat the argument on every launch while both profiles exist. No selection
   is saved automatically. The option selects a known, existing profile; it
   does not merge, create, or import other profiles.
4. Verify that the expected project and conversation history is visible.
   To switch back, quit all instances and launch again with the other profile
   selected. The other directory remains untouched. A regular restart without
   the override will continue to stop at the conflict rather than guessing.

If a recognized profile or its data directory is unreadable or is not a
regular directory, startup stops even if another directory looks usable.
Resolve permissions, inspect links or restore from a verified backup before
retrying. The application does not relocate questionable files or silently
create an empty replacement. To consolidate separate profiles, keep the
backups and use the application's existing documented project archive
export/import workflow where appropriate; the application does not support an
automatic complete profile merge.

Typical Electron application-data roots are `~/Library/Application Support`
on macOS, `%APPDATA%` on Windows, and `$XDG_CONFIG_HOME` or `~/.config` on Linux.
Use the exact paths from the startup error because OS configuration can change
these roots.
