
## Install or update

On Windows, in PowerShell. It installs the app and the `saturn` command, for your user only and without needing Node.js:

```powershell
irm https://github.com/fraa2a/saturn/releases/latest/download/install.ps1 | iex
```

For the command alone, on any system with Node.js 22.19 or newer:

```bash
npm install -g --cpu=none https://github.com/fraa2a/saturn/releases/latest/download/saturn-agent.tgz
```

The installer is not signed: downloaded with a browser, Windows may warn about it.
