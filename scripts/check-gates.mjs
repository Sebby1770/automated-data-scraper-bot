import process from "node:process";
import { gateCommand } from "./gate-command.mjs";

const { stdout, stderr, status } = gateCommand(process.argv.slice(2));
if (stdout) process.stdout.write(stdout);
if (stderr) process.stderr.write(stderr);
process.exitCode = status;
