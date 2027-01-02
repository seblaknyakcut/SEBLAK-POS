window.expensePhotos = (() => {
  const endpoint = "https://script.google.com/macros/s/AKfycbyPtvqx_O7bK5YL_u4A8VwADZQyRrXYa4G5b9cERYuQXLi89zLPhKVCutczMHHuMSbksg/exec";
  let db;
  async function access(code,photo,action) {
    if (!expenseAccess(code,"expenses") && !expenseAccess(code,"expenseReports") && !expenseSyncMerchants(activeStaff()).some(m => m.code === code)) throw Error();
    if (!db) db = await new Promise((resolve,reject) => {
      const req = indexedDB.open("seblak-expense-photos",1);
      req.onupgradeneeded = () => req.result.createObjectStore("images");
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return new Promise((resolve,reject) => {
      const tx = db.transaction("images","readwrite");
      const result = action(tx.objectStore("images"),[code,photo]);
      tx.oncomplete = () => resolve(result.result);
      tx.onabort = () => reject(tx.error);
    });
  }
  const store = (code,photo,blob) => access(code,photo,(table,key) => table.put(blob,key));
  const get = (code,photo) => access(code,photo,(table,key) => table.get(key));
  const remove = (code,photo) => access(code,photo,(table,key) => table.delete(key));
  function encodePhoto(blob) {
    return new Promise((resolve,reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }
  async function transfer(code,id,photo,method,body) {
    if (!endpoint) throw Error("Google Drive belum aktif");
    const data = body ? await encodePhoto(body) : undefined;
    const abort = new AbortController();
    const timeout = setTimeout(() => abort.abort(),60000);
    try {
      const response = await fetch(endpoint,{
        method:"POST",credentials:"omit",redirect:"follow",signal:abort.signal,
        headers:{"Content-Type":"text/plain;charset=utf-8"},
        body:JSON.stringify({code,id,photo,method,data})
      });
      if (!response.ok) throw Error("Google Drive tidak tersedia");
      const result = await response.json();
      if (result.ok !== true) throw Error("Foto belum tersinkron");
      return result;
    } finally { clearTimeout(timeout); }
  }
  async function read(code,id,photo) {
    if (!expenseAccess(code,"expenses") && !expenseAccess(code,"expenseReports")) throw Error();
    const local = await get(code,photo);
    if (local) return local;
    const {data} = await transfer(code,id,photo,"GET");
    if (!data || data.length > 5592408) throw Error();
    const bytes = atob(data);
    if (!bytes.startsWith("RIFF") || bytes.slice(8,12) !== "WEBP") throw Error();
    const blob = new Blob([Uint8Array.from(bytes,c => c.charCodeAt(0))],{type:"image/webp"});
    await store(code,photo,blob);
    return blob;
  }
  async function sync(code,id,photo,deleted) {
    if (deleted) {
      await transfer(code,id,photo,"DELETE");
      return remove(code,photo);
    }
    const blob = await get(code,photo);
    if (!blob) throw Error();
    await transfer(code,id,photo,"PUT",blob);
  }
  return {store,read,sync,remove,enabled:Boolean(endpoint)};
})();

