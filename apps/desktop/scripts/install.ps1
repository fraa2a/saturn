# Installs Saturn on Windows, or updates it: the app and the `saturn` command.
# Usage: irm https://github.com/fraa2a/saturn/releases/latest/download/install.ps1 | iex
& {
	$ErrorActionPreference = 'Stop'
	$ProgressPreference = 'SilentlyContinue'
	$url = 'https://github.com/fraa2a/saturn/releases/latest/download/Saturn-setup.exe'
	$uninstallKey = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Saturn'
	$installed = Get-ItemProperty $uninstallKey -ErrorAction SilentlyContinue
	if ($installed) {
		# A silent installer would close them without asking.
		$folder = $installed.InstallLocation.Trim('"')
		$open = Get-Process | Where-Object { $_.Path -and $_.Path.StartsWith("$folder\") }
		if ($open) { throw 'Saturn is open. Close its window and its terminals, then run this again.' }
	}

	Write-Host 'Downloading Saturn...'
	$setup = Join-Path ([IO.Path]::GetTempPath()) "saturn-setup-$PID.exe"
	try {
		[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
		Invoke-WebRequest $url -OutFile $setup -UseBasicParsing
		Write-Host 'Installing...'
		$run = Start-Process $setup '/S' -PassThru -Wait
		if ($run.ExitCode -ne 0) { throw "The installer stopped with code $($run.ExitCode)." }
	} finally {
		Remove-Item $setup -ErrorAction SilentlyContinue
	}

	$engine = Join-Path (Get-ItemProperty $uninstallKey).InstallLocation.Trim('"') 'engine'
	if (-not (Test-Path "$engine\saturn\node_modules\@anthropic-ai\claude-agent-sdk\package.json")) {
		Write-Warning "Claude's Agent SDK could not be downloaded from npm: Claude's models will not answer until you run this again."
	}
	# This terminal read the PATH before the command was on it.
	if (($env:Path -split ';') -notcontains "$engine\bin") { $env:Path = "$engine\bin;$env:Path" }
	Write-Host 'Saturn is installed. Open it from the Start menu, or run: saturn'
	if (Get-Command saturn -All | Where-Object { $_.Source -and -not $_.Source.StartsWith("$engine\") }) {
		Write-Host 'An older copy from npm is also here. To remove it: npm uninstall -g saturn-agent'
	}
}
