// Install the built ZIP temporarily in the disposable Firefox test profile.
const [port, path] = process.argv.slice(2);
const ws = new WebSocket(`ws://127.0.0.1:${port}/session`);
const timeout = setTimeout(() => { throw Error("Firefox installation timed out"); }, 12000);
function send(id, method, params) {
  ws.send(JSON.stringify({ id, method, params }));
}
ws.onopen = () => send(1, "session.new", { capabilities: {} });
ws.onerror = event => { throw event.error; };
ws.onmessage = event => {
  const { type, id, result, message } = JSON.parse(event.data);
  if (type === "error") throw Error(message);
  if (id === 1) send(2, "webExtension.install", { extensionData: { type: "archivePath", path } });
  if (id === 2) {
    console.log(result.extension);
    clearTimeout(timeout);
    ws.close();
  }
};
