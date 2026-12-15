// Maze Escape v2.0.0 — Electron security-hardened launcher.
// Browser game runs WITHOUT Node integration, remote module or privileged IPC.
const path = require('node:path');
const {app, BrowserWindow, globalShortcut, Menu, ipcMain, shell} = require('electron');
const {autoUpdater} = require('electron-updater');
app.commandLine.appendSwitch('use-angle','d3d11');
app.commandLine.appendSwitch('enable-gpu-rasterization');
// Avoid ignore-gpu-blocklist and untrusted web page Node integration.
let win=null, splash=null, downloadPending=false, updaterWatchdog=null, updateWindowActive=false;
function clearUpdaterWatchdog(){if(updaterWatchdog){clearTimeout(updaterWatchdog);updaterWatchdog=null;}}
autoUpdater.autoDownload=false;
autoUpdater.autoInstallOnAppQuit=false;

function secureWebPreferences(updater=false){
 return {nodeIntegration:false,contextIsolation:true,sandbox:true,
   webSecurity:true,allowRunningInsecureContent:false,webviewTag:false,
   ...(updater?{preload:path.join(__dirname,'updater-preload.js')}:{})};
}
function attachWindowGuards(view){
 view.webContents.setWindowOpenHandler(({url})=>{
   try{const u=new URL(url);
       // Only official AstraX external links open in the system browser.
       if(u.protocol==='https:' && ['astraxgames.com','www.astraxgames.com'].includes(u.hostname))
         shell.openExternal(url).catch(()=>{});
   }catch(_){};
   return {action:'deny'};
 });
 view.webContents.on('will-navigate',(event,url)=>{
   if(url !== view.webContents.getURL())event.preventDefault();
 });
}
function disposeSplash(){if(splash&&!splash.isDestroyed()){splash.destroy();}splash=null;}
function startSplash(){
 splash=new BrowserWindow({width:400,height:300,frame:false,transparent:false,alwaysOnTop:true,
   webPreferences:secureWebPreferences()});
 splash.loadFile('splash.html').catch(()=>{});
 // Production updater check; no updater service or offline network => game loads.
 if(app.isPackaged){
   updaterWatchdog=setTimeout(()=>{console.warn('[Maze Escape] Updater check timeout; starting game.');launchMainGame();},15000);
   autoUpdater.checkForUpdates().catch(error=>{
      console.warn('[Maze Escape] Update check skipped:',error.message);launchMainGame();});
 } else launchMainGame();
}
function launchMainGame(){
 clearUpdaterWatchdog();
 if(win&&!win.isDestroyed())return;
 win=new BrowserWindow({fullscreen:true,autoHideMenuBar:true,show:false,
   icon:path.join(__dirname,'icon.ico'),webPreferences:secureWebPreferences()});
 attachWindowGuards(win);
 win.loadFile('index.html').catch(e=>console.error('Game window load error:',e));
 win.once('ready-to-show',()=>{disposeSplash();if(win&&!win.isDestroyed())win.show();});
}
function launchUpdateScreen(){
 clearUpdaterWatchdog();
 if(win&&!win.isDestroyed())return;
 win=new BrowserWindow({width:700,height:450,frame:false,transparent:false,
   icon:path.join(__dirname,'icon.ico'),webPreferences:secureWebPreferences(true)});
 attachWindowGuards(win);
 win.loadFile('update.html').catch(e=>{
    console.error('[Maze Escape] Updater window failed:',e);
    if(win&&!win.isDestroyed())win.destroy();
    win=null;updateWindowActive=false;launchMainGame();
  });
 win.once('ready-to-show',()=>{disposeSplash();if(win&&!win.isDestroyed())win.show();});
}
autoUpdater.on('update-available',()=>launchUpdateScreen());
autoUpdater.on('update-not-available',()=>launchMainGame());
function reportDownloadError(error){
  const message=(error&&error.message)||String(error)||'Unknown download error';
  console.error('[Maze Escape] Update download failed:',message);
  downloadPending=false;
  if(updateWindowActive && win && !win.isDestroyed() && !win.webContents.isDestroyed()){
    win.webContents.send('download-error', message);
  }
}
autoUpdater.on('error',err=>{
  if(updateWindowActive)reportDownloadError(err);
  else{console.warn('[Maze Escape] Update check skipped:',err.message);launchMainGame();}
});
autoUpdater.on('download-progress',p=>{
 if(win&&!win.isDestroyed())win.webContents.send('download-progress',{
  percent:Number(p.percent)||0,bytesPerSecond:Number(p.bytesPerSecond)||0,
  transferred:Number(p.transferred)||0,total:Number(p.total)||0});
});
autoUpdater.on('update-downloaded',()=>{downloadPending=false;autoUpdater.quitAndInstall();});
ipcMain.on('start-download',event=>{
 if(!updateWindowActive||!win||win.isDestroyed()||event.sender!==win.webContents||downloadPending)return;
 downloadPending=true;
 autoUpdater.downloadUpdate().catch(reportDownloadError);
});
ipcMain.on('quit-app',event=>{if(win&&event.sender===win.webContents)app.quit();});
app.whenReady().then(()=>{
 Menu.setApplicationMenu(null);
 startSplash();
 globalShortcut.register('F11',()=>{});
});
app.on('window-all-closed',()=>{if(process.platform!=='darwin')app.quit();});
app.on('will-quit',()=>globalShortcut.unregisterAll());
