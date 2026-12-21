// Exercise the real server-side transport with only the AWS Invoke call replaced.
// The parent and this process exchange test data exclusively through private pipes.
import { createInterface } from "node:readline";
import { internalOrigin, invokeApi } from "../apps/web/src/lib/aws-runtime.ts";

const lines = createInterface({input:process.stdin, terminal:false})[Symbol.asyncIterator]();
function send(message) {
  process.stdout.write(JSON.stringify(message)+"\n");
}
const invoke=invokeApi({
  async send(command) {
    send(JSON.parse(Buffer.from(command.input.Payload).toString("utf8")));
    const {value} = await lines.next();
    return {StatusCode:200,Payload:Buffer.from(value)};
  },
}, "local-mock");

while (true) {
  const {value, done}=await lines.next();
  if(done) break;
  const {path, ...options} = JSON.parse(value);
  const response = await invoke(new URL(path, internalOrigin), options);
  send({status:response.status,headers:Object.fromEntries(response.headers),
    bytes:Buffer.from(await response.arrayBuffer()).toString("base64")});
}
