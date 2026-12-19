import { DefaultSandbox, defineSandbox } from "eve/sandbox";

// The meteorologist's research computer: Ubuntu (eve's default image) with
// Python weather tools in /workspace/.venv. Presenters have no sandbox file.
// Network: Docker allows only "allow-all" or "deny-all". When we deploy on
// Vercel, switch to a domain allow-list (NWS, SPC, NHC, NOAA data).
export const environment = DefaultSandbox.environment({
  prepare: async (sandbox) => {
    for (const command of [
      "sudo apt-get update && sudo apt-get install -y python3-venv",
      "python3 -m venv /workspace/.venv",
      "/workspace/.venv/bin/pip install --upgrade pip",
      "/workspace/.venv/bin/pip install numpy pandas xarray netCDF4 eccodes cfgrib metpy siphon requests",
    ]) {
      const result = await sandbox.run({ command });
      if (result.exitCode !== 0) {
        throw new Error(`Sandbox setup failed: ${result.stderr || result.stdout}`);
      }
    }
  },
});

export default defineSandbox(() => environment.open());
