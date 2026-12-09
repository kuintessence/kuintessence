const form = document.querySelector("form");
const address = document.querySelector("#server-url");
const error = document.querySelector("#error");
const localStatus = document.querySelector("#local");

form.addEventListener("submit", (event) => {
  event.preventDefault();
  let url;
  try {
    url = new URL(address.value);
  } catch {
    error.textContent = "请输入完整的平台地址。";
    return;
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (
    url.username ||
    url.password ||
    !(url.protocol === "https:" || (loopback && url.protocol === "http:"))
  ) {
    error.textContent = "请输入 HTTPS 平台地址。本机回环地址也支持 HTTP。";
    return;
  }
  window.location.assign(url.href);
});

window.__TAURI__.core
  .invoke("local_port")
  .then((port) => {
    const url = `http://127.0.0.1:${port}/`;
    const link = document.createElement("a");
    link.href = url;
    link.textContent = "打开本机调度器";
    localStatus.textContent = "本机调度器已就绪。";
    localStatus.after(link);
  })
  .catch(() => {
    localStatus.textContent = "本机调度器不可用。输入平台地址即可使用远程集群。";
  });
