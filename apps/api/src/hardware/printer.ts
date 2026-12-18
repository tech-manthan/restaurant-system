import { isPrivateIPv4 } from "@parosa/shared";
import { Socket } from "node:net";
import type { Config } from "../config";

export function lanPrintingAllowed(cfg: Config): boolean {
  return cfg.LAN_PRINTING ? cfg.LAN_PRINTING === "true" : cfg.DEPLOY_MODE === "selfhost";
}

export type RawSender = (host: string, port: number, data: Uint8Array) => Promise<void>;

/** Send raw ESC/POS bytes to a printer's port 9100. Private addresses only, 5 second limit. */
export const sendRaw: RawSender = (host, port, data) =>
  new Promise((resolve, reject) => {
    if (!isPrivateIPv4(host) || port < 9100 || port > 9109) return reject(new Error("Only local network printers on ports 9100-9109"));
    const s = new Socket();
    const fail = (e: Error) => {
      s.destroy();
      reject(e);
    };
    s.setTimeout(5000, () => fail(new Error("The printer didn't answer")));
    s.once("error", () => fail(new Error("Couldn't reach the printer")));
    s.connect(port, host, () => {
      s.end(Buffer.from(data), () => resolve());
    });
  });
