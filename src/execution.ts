import { spawn } from "node:child_process";
import { constants } from "node:os";

export async function executeCommand(command: string): Promise<number> {
  const child = spawn(command, { shell: true, stdio: "inherit" });
  const completion = new Promise<number>((resolve, reject) => {
    let childError: Error | undefined;
    child.on("error", (error) => { childError ??= error; });
    child.once("close", (code, signal) => {
      if (childError) {
        reject(childError);
        return;
      }

      const signalNumber = signal === null ? undefined : constants.signals[signal];
      resolve(code ?? (signalNumber === undefined ? 1 : 128 + signalNumber));
    });
  });

  const forwardSignal = (signal: NodeJS.Signals): void => {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill(signal);
    }
  };
  process.on("SIGINT", forwardSignal);
  process.on("SIGTERM", forwardSignal);
  try {
    return await completion;
  } finally {
    process.off("SIGINT", forwardSignal);
    process.off("SIGTERM", forwardSignal);
  }
}
