param(
    [Parameter(Mandatory = $true)]
    [string]$Percorso
)

$ErrorActionPreference = 'Stop'
if (-not $Percorso.StartsWith('\\')) {
    throw 'Indica un percorso UNC, per esempio \\server\condivisione.'
}

$item = Get-Item -LiteralPath $Percorso
if (-not $item.PSIsContainer) {
    throw 'Il percorso deve essere una cartella.'
}

$connection = Get-SmbConnection | Where-Object {
    $root = "\\$($_.ServerName)\$($_.ShareName)"
    $Percorso.StartsWith($root, [System.StringComparison]::OrdinalIgnoreCase)
}

if (-not $connection) {
    throw 'Windows non mostra una connessione SMB attiva per questo percorso.'
}

$connection | Select-Object ServerName, ShareName, Dialect, Encrypted, Signed | Format-Table -AutoSize
Write-Host 'Controllo in sola lettura completato. Avvia l’analisi prima di provare l’allineamento.'
