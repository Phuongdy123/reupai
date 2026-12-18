param(
    [string]$DataRoot = $(if ($env:REUP_DATA_DIR) { $env:REUP_DATA_DIR } else { "D:\ReupAI-Data" })
)

$ErrorActionPreference = "Stop"

$VenvDir = Join-Path $DataRoot "propainter-venv"
$ModelsDir = Join-Path $DataRoot "models"
$RepoDir = Join-Path $ModelsDir "ProPainter"
$WeightsDir = Join-Path $RepoDir "weights"

New-Item -ItemType Directory -Path $DataRoot, $ModelsDir -Force | Out-Null

$PythonSys = (Get-Command python -ErrorAction SilentlyContinue).Source
if (-not $PythonSys) {
    $PythonSys = "C:\Users\duyph\AppData\Local\Programs\Python\Python313\python.exe"
}
if (-not (Test-Path -LiteralPath $PythonSys)) {
    throw "Không tìm thấy Python trên hệ thống để tạo propainter-venv."
}

if (-not (Test-Path -LiteralPath (Join-Path $VenvDir "Scripts\python.exe"))) {
    Write-Host "[1/4] Đang tạo môi trường riêng tại $VenvDir ..."
    & $PythonSys -m venv $VenvDir
}
$VenvPy = Join-Path $VenvDir "Scripts\python.exe"

Write-Host "[2/4] Đang cài PyTorch CUDA + thư viện ProPainter (không ảnh hưởng bộ cài ReupAI.exe)..."
& $VenvPy -m pip install --upgrade pip
& $VenvPy -m pip install torch torchvision --index-url https://download.pytorch.org/whl/cu124
& $VenvPy -m pip install einops scipy imageio imageio-ffmpeg av opencv-python-headless numpy tqdm

if (-not (Test-Path -LiteralPath (Join-Path $RepoDir "inference_propainter.py"))) {
    Write-Host "[3/4] Đang tải mã nguồn sczhou/ProPainter về $RepoDir ..."
    git clone --depth 1 https://github.com/sczhou/ProPainter.git $RepoDir
}

Write-Host "[4/4] Đang tải weights chính thức của ProPainter..."
New-Item -ItemType Directory -Path $WeightsDir -Force | Out-Null
$WeightBase = "https://github.com/sczhou/ProPainter/releases/download/v0.1.0"
foreach ($wf in @("ProPainter.pth", "raft-things.pth", "recurrent_flow_completion.pth")) {
    $dst = Join-Path $WeightsDir $wf
    if (-not (Test-Path -LiteralPath $dst)) {
        Write-Host "  -> Tải $wf ..."
        Invoke-WebRequest -Uri "$WeightBase/$wf" -OutFile $dst
    }
}

Write-Host "`n[OK] Đã cài đặt xong ProPainter Local GPU tại $RepoDir"
Write-Host "Kiểm tra nhanh CUDA:"
& $VenvPy -c "import torch; print('torch:', torch.__version__, 'cuda_available:', torch.cuda.is_available(), 'device:', torch.cuda.get_device_name(0) if torch.cuda.is_available() else 'CPU')"
