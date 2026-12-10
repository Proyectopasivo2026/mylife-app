const { app, BrowserWindow, shell, Tray, Menu, nativeImage, session } = require('electron');
const path = require('path');

let mainWindow;
let tray;

// Algunas tarjetas de video, al combinarse con herramientas de control o
// captura remota de pantalla (como cuando Claude controla el equipo, o
// apps de escritorio remoto), no logran capturar correctamente el
// contenido "acelerado por hardware" de Electron — el resultado es que
// la ventana se ve en negro para quien la está viendo remotamente,
// aunque en la pantalla física del PC se vea normal.
//
// Desactivar la aceleración por hardware evita ese problema. La app se
// sigue viendo exactamente igual en uso normal; el único costo es un
// uso de CPU levemente mayor en vez de GPU, algo imperceptible para
// una app como esta (no hace animaciones 3D ni video pesado).
app.disableHardwareAcceleration();

// Evita que se abran dos instancias de la app. Si el usuario hace doble
// clic en el .exe mientras la app ya está corriendo (aunque esté oculta
// en la bandeja del sistema), esta segunda instancia se cierra sola y
// en su lugar mostramos/enfocamos la ventana que ya existía.
const obtuvoElBloqueo = app.requestSingleInstanceLock();

if (!obtuvoElBloqueo) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      if (!mainWindow.isVisible()) mainWindow.show();
      mainWindow.focus();
    }
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    icon: path.join(__dirname, 'build', 'icon.png'),
    backgroundColor: '#0a0a0f',
    autoHideMenuBar: true, // oculta la barra de menú clásica (Archivo/Editar/...)
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      webviewTag: true,            // Mercado Público embebido en la app
      backgroundThrottling: false, // sigue sincronizando y manteniendo la sesión con la ventana oculta
    },
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));

  // Cualquier enlace que la app intente abrir en "otra pestaña" (como el
  // login de Google) se abre en el navegador real del sistema, no dentro
  // de esta ventana — igual que configuramos en el APK.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });

  // Minimizar a la bandeja del sistema en vez de cerrar, para que la
  // sincronización en segundo plano siga corriendo.
  mainWindow.on('close', (event) => {
    if (!app.isQuitting) {
      event.preventDefault();
      mainWindow.hide();
    }
    return false;
  });
}

function createTray() {
  const iconPath = path.join(__dirname, 'build', 'icon.png');
  const icon = nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  tray.setToolTip('My Life App');

  const contextMenu = Menu.buildFromTemplate([
    {
      label: 'Abrir My Life App',
      click: () => { mainWindow.show(); },
    },
    {
      label: 'Salir',
      click: () => { app.isQuitting = true; app.quit(); },
    },
  ]);
  tray.setContextMenu(contextMenu);

  tray.on('click', () => { mainWindow.show(); });
}

// ── Mercado Público: sesión guardada para siempre ──
// El sitio guarda el login en cookies "de sesión" que Chromium borra al cerrar la app.
// Les ponemos fecha de vencimiento (30 días, se renueva sola mientras uses la app).
const MP_PARTICION = 'persist:mercadopublico';
const MP_DIAS = 30;
function prepararSesionMercadoPublico() {
  const ses = session.fromPartition(MP_PARTICION);
  ses.setUserAgent(app.userAgentFallback.replace(/\s*Electron\/[\d.]+/i, ''));
  ses.cookies.on('changed', async (_e, cookie, _cause, removed) => {
    if (removed || !cookie.session) return;
    if (!/mercadopublico\.cl$|chilecompra\.cl$/i.test(cookie.domain.replace(/^\./, ''))) return;
    const host = cookie.domain.replace(/^\./, '');
    try {
      await ses.cookies.set({
        url: `https://${host}${cookie.path || '/'}`,
        name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path,
        secure: cookie.secure, httpOnly: cookie.httpOnly, sameSite: cookie.sameSite,
        expirationDate: Math.floor(Date.now() / 1000) + MP_DIAS * 86400,
      });
    } catch (e) { /* cookie que no se puede reescribir */ }
  });
  // Guarda la sesión en disco cada 20 s por si el PC se apaga de golpe.
  setInterval(() => { try { ses.cookies.flushStore(); ses.flushStorageData(); } catch (e) {} }, 20000);
}

// El login pasa por ClaveÚnica: todo enlace http(s) que abra el sitio se carga dentro del mismo recuadro.
app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() !== 'webview') return;
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) contents.loadURL(url).catch(() => {});
    else if (/^mailto:|^tel:/i.test(url)) shell.openExternal(url);
    return { action: 'deny' };
  });
});
app.on('web-contents-created', (_e, contents) => {
  contents.on('will-attach-webview', (ev, webPreferences, params) => {
    // Solo se permite el recuadro de Mercado Público, sin permisos especiales.
    delete webPreferences.preload;
    webPreferences.nodeIntegration = false;
    webPreferences.contextIsolation = true;
    if (params.partition !== MP_PARTICION) ev.preventDefault();
  });
});

app.whenReady().then(() => {
  prepararSesionMercadoPublico();
  createWindow();
  createTray();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
    else mainWindow.show();
  });
});

app.on('window-all-closed', () => {
  // En Windows, dejamos la app viva en la bandeja del sistema en vez de
  // cerrarla del todo, para que siga sincronizando en segundo plano.
  if (process.platform !== 'darwin') {
    // no llamamos a app.quit() aquí a propósito
  }
});

app.on('before-quit', () => {
  app.isQuitting = true;
  try { session.fromPartition(MP_PARTICION).cookies.flushStore(); } catch (e) {}
});
