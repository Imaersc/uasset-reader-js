const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("reader", {
    configuration: function configuration() { return ipcRenderer.invoke("config-read"); },
    editConfiguration: function editConfiguration() { return ipcRenderer.invoke("config-edit"); },
    history: function history() { return ipcRenderer.invoke("history-read"); },
    chooseDirectory: function chooseDirectory() { return ipcRenderer.invoke("directory-choose"); },
    choosePackage: function choosePackage() { return ipcRenderer.invoke("package-choose"); },
    scan: function scan(directory) { return ipcRenderer.invoke("directory-scan", directory); },
    onProgress: function onProgress(report) {
        ipcRenderer.on("scan-progress", function receive(event, count) { report(count); });
    },
    search: function search(query, category, page) { return ipcRenderer.invoke("catalog-search", query, category, page); },
    open: function open(file, indexed) { return ipcRenderer.invoke("package-open", file, indexed); },
    openDropped: function openDropped(file) { return ipcRenderer.invoke("package-open", webUtils.getPathForFile(file), false); },
    detail: function detail(id, page, index, query) { return ipcRenderer.invoke("package-detail", id, page, index, query); },
    hex: function hex(source, start, length) { return ipcRenderer.invoke("package-hex", source, start, length); }
});
