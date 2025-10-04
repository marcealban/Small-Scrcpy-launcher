# Small Scrcpy Launcher

This project bundles a small Electron-based launcher for [scrcpy](https://github.com/Genymobile/scrcpy) with helpers for device management and icon extraction.

## Portable binaries directory

The packaged build now ships as a directory target. When running `npm run build`, `electron-builder` creates a folder (for example, `dist/win-unpacked`) that already contains `ScrcpyLauncher.exe` and the `launcher_binaries` directory side by side. You can zip or distribute this directory as-is; users simply launch the executable directly from the unpacked folder without any temporary extraction.

The bundled `launcher_binaries` directory stores:

- `scrcpy.exe` and its accompanying DLLs.
- `adb.exe` used for device communication.
- Supporting payloads such as `IconExtractor.apk`.

Because the binaries live next to the executable, the launcher reuses them across runs and avoids copying files into `%LOCALAPPDATA%\\Temp` or other transient locations.
