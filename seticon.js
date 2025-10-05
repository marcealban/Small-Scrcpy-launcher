const fs = require('fs');
const path = require('path');
const ffi = require('ffi-napi');
const ref = require('ref-napi');

const WM_SETICON = 0x0080;
const ICON_SMALL = 0;
const ICON_BIG = 1;
const LR_LOADFROMFILE = 0x0010;
const IMAGE_ICON = 1;

const voidPtr = ref.refType(ref.types.void);
const HWND = voidPtr;
const HICON = voidPtr;
const HINSTANCE = voidPtr;

const user32 = ffi.Library('user32', {
  FindWindowW: [HWND, ['pointer', 'pointer']],
  LoadImageW: [HICON, [HINSTANCE, 'pointer', ref.types.uint32, ref.types.int32, ref.types.int32, ref.types.uint32]],
  SendMessageW: [ref.types.long, [HWND, ref.types.uint32, ref.types.size_t, 'pointer']],
});

function toWideBuffer(input) {
  return Buffer.from(`${input}\0`, 'ucs2');
}

function main() {
  try {
    const [packageName, windowTitle] = process.argv.slice(2);

    if (!packageName || !windowTitle) {
      console.error('✖ Uso: node seticon.js <paquete> "TítuloScrcpy"');
      process.exitCode = 1;
      return;
    }

    const iconPath = path.join(__dirname, 'cache_iconos', `${packageName}.ico`);
    if (!fs.existsSync(iconPath)) {
      console.error(`✖ No se encontró el icono: ${iconPath}`);
      process.exitCode = 1;
      return;
    }

    const windowHandle = user32.FindWindowW(ref.NULL_POINTER, toWideBuffer(windowTitle));
    if (!windowHandle || ref.isNull(windowHandle)) {
      console.error(`✖ No se encontró la ventana con título "${windowTitle}"`);
      process.exitCode = 1;
      return;
    }

    const iconHandle = user32.LoadImageW(ref.NULL_POINTER, toWideBuffer(iconPath), IMAGE_ICON, 0, 0, LR_LOADFROMFILE);
    if (!iconHandle || ref.isNull(iconHandle)) {
      console.error(`✖ No se pudo cargar el icono desde ${iconPath}`);
      process.exitCode = 1;
      return;
    }

    user32.SendMessageW(windowHandle, WM_SETICON, ICON_BIG, iconHandle);
    user32.SendMessageW(windowHandle, WM_SETICON, ICON_SMALL, iconHandle);

    console.log('✔ Icono cambiado');
  } catch (error) {
    console.error(`✖ Error inesperado: ${error.message}`);
    process.exitCode = 1;
  }
}

main();
