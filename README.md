# Small Scrcpy Launcher

This project bundles a small Electron-based launcher for [scrcpy](https://github.com/Genymobile/scrcpy) with helpers for device management and icon extraction.

## Portable binaries directory

The application now keeps downloaded binaries in a persistent folder named `launcher_binaries` that sits next to the executable (or inside `PORTABLE_EXECUTABLE_DIR` when using the portable build). The folder stores:

- `scrcpy.exe` and its accompanying DLLs.
- `adb.exe` used for device communication.
- Supporting payloads such as `IconExtractor.apk`.

The launcher creates the directory on startup and reuses it across runs so that scrcpy and its tools remain available even after closing the app.
