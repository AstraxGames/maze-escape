// Only updater capabilities: never expose Node.js or unrestricted IPC to HTML.
const {contextBridge,ipcRenderer}=require('electron');
contextBridge.exposeInMainWorld('mazeUpdater',Object.freeze({
  startDownload:()=>ipcRenderer.send('start-download'),
  quit:()=>ipcRenderer.send('quit-app'),
  onProgress:callback=>{if(typeof callback !== 'function')return;
    ipcRenderer.on('download-progress',(_event,value)=>callback(value));},
  onError:callback=>{if(typeof callback !== 'function')return;
    ipcRenderer.on('download-error',(_event,message)=>callback(String(message||'Download failed')));}
}));
