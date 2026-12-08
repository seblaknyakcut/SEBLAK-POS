"use strict";

const merchantCustomer = (() => {
  const params = new URLSearchParams(location.search);
  const supplied = params.get("merchant")?.trim() || "";
  const code = /^[\w-]{1,64}$/.test(supplied) ? supplied : "";
  const root = new URL("../../", document.baseURI);
  const scope = "seblak:customer:" + code + ":";
  return {
    code,
    databaseName: scope + "orders",
    orderUrl: new URL("order/", root).href,
    logo: new URL("assets/app-logo.png", root).href,
    directDelivery: params.get("mode") === "delivery" || params.get("layanan") === "delivery" || /\/delivery\/?$/.test(location.pathname),
    supabaseUrl: "https://yqgnvdcceqnvnuzfhmpe.supabase.co",
    publicKey: "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InlxZ252ZGNjZXFudm51emZobXBlIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTEzNDA5NTksImV4cCI6MjEwNjkxNjk1OX0.B0EKdmDHU6Wql85n9pH6mPYCe8g8pwFU4P_lUP35UAo",
    storage(storage) {
      return {
        getItem: key => storage.getItem(scope + key),
        setItem: (key, value) => storage.setItem(scope + key, value),
        removeItem: key => storage.removeItem(scope + key)
      };
    }
  };
})();

const localStorage = merchantCustomer.storage(window.localStorage);
const sessionStorage = merchantCustomer.storage(window.sessionStorage);
