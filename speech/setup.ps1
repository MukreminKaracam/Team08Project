param([string]$Python = "py", [switch]$Cpu)
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot
if (!(Test-Path -LiteralPath '.venv/Scripts/python.exe')) {
    if ($Python -eq 'py') { & py -3.12 -m venv .venv }
    else { & $Python -m venv .venv }
    if ($LASTEXITCODE -ne 0) { throw 'Python 3.12 kurun veya -Python ile yolunu verin.' }
}
$index = if ($Cpu) { 'https://download.pytorch.org/whl/cpu' } else { 'https://download.pytorch.org/whl/cu128' }
& ./.venv/Scripts/python.exe -m pip install torch==2.8.0 torchaudio==2.8.0 --index-url $index
if ($LASTEXITCODE -ne 0) { throw 'PyTorch kurulumu başarısız.' }
& ./.venv/Scripts/python.exe -m pip install -r requirements.txt
if ($LASTEXITCODE -ne 0) { throw 'Coqui kurulumu başarısız.' }
& ./.venv/Scripts/python.exe -X utf8 -m unittest discover -s tests -v
if ($LASTEXITCODE -ne 0) { throw 'Testler başarısız.' }
