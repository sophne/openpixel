import { app } from 'electron';
import { execFile } from 'node:child_process';
import path from 'node:path';
import { agentArguments, handOverToAgentProgram, startAgentProgram, type AppLocation } from './agent-command';

/* The main process starts here. Started by an agent as its MCP server (`OpenPixel --mcp`, `--mcp-http`), the
   native program does the work (agent-command.ts) and the window app (main.ts) never loads: no window, and no word
   on standard output. Any other start is the window app. */

const where: AppLocation = { desktopFolder: path.join(__dirname, '..'), packaged: app.isPackaged, resourcesPath: process.resourcesPath };
const agent = agentArguments(process.argv, app.isPackaged);

if (agent === null) require('./main');
else if (process.platform !== 'darwin') handOverToAgentProgram(where);
else agentStandIn(agent);

/** macOS counts this process as a running copy of OpenPixel and sends it the app's launches: a click on the Dock
    icon, a model opened in Finder, `open -a OpenPixel`. So it stays out of the Dock, keeps its event loop running
    to answer them, and passes each one on to a new copy of the app. That copy shows the window, or, when the window
    app is open already, hands the launch to it (`second-instance` in main.ts) and quits. */
function agentStandIn(list: string[]): void {
  // A process with no window: no graphics process and no network process of its own.
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('in-process-gpu');
  app.commandLine.appendSwitch('enable-features', 'NetworkServiceInProcess2');
  // Hidden before the launch finishes, and again after: AppKit can still make the process a regular app while it
  // finishes launching, and a copy started that way kept its icon in the Dock (seen with Codex's MCP servers).
  const hide = (): void => { app.dock?.hide(); };
  hide();
  app.on('will-finish-launching', hide);
  void app.whenReady().then(hide);
  startAgentProgram(where, list);

  const files: string[] = [];
  let timer: NodeJS.Timeout | undefined;
  // Files opened together arrive one by one: they go to the window app in one launch.
  const launchWindowApp = (): void => {
    hide();
    clearTimeout(timer);
    timer = setTimeout(() => {
      // The app's bundle (in development Electron's, which is then told the app's folder).
      const bundle = path.resolve(process.execPath, '..', '..', '..');
      const args = [...(app.isPackaged ? [] : [app.getAppPath()]), ...files.splice(0)];
      execFile('/usr/bin/open', ['-n', bundle, ...(args.length ? ['--args', ...args] : [])], (e) => {
        if (e) process.stderr.write(`OpenPixel: could not open the app: ${e.message}\n`);
      });
    }, 100);
  };
  app.on('activate', launchWindowApp);
  app.on('open-file', (e, file) => { e.preventDefault(); files.push(file); launchWindowApp(); });
}
