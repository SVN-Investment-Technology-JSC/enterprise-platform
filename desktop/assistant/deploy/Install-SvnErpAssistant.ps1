<#
.SYNOPSIS
  Cài trợ lý thông báo SVN ERP cho người dùng hiện tại (cài theo người dùng, KHÔNG cần quyền quản trị), chạy im lặng.

.DESCRIPTION
  Chạy `erp-assistant.exe --install --silent [--link-code <mã>]`: chép app vào %LOCALAPPDATA%\SVN ERP Assistant\, đăng ký tự chạy
  và đường dẫn svnerp-assistant://, tạo lối tắt Start Menu rồi chạy app nền. Không cửa sổ, không thông báo, không hộp thoại.
  Chạy lại nhiều lần an toàn: bản đã cài chỉ bị ghi đè khi tệp mới có phiên bản cao hơn; dữ liệu và liên kết hiện có được giữ.

  PHẢI chạy trong phiên của chính người dùng cần cài (cài theo người dùng):
    - GPO: User Configuration > Windows Settings > Scripts > Logon (PowerShell Scripts).
    - Intune: Devices > Scripts > "Run this script using the logged on credentials" = Yes.
    - Chạy dưới SYSTEM sẽ cài vào hồ sơ của SYSTEM, không phải của người dùng.

  Ghi nhật ký vào -LogPath (mặc định %LOCALAPPDATA%\SVN ERP Assistant\install.log). Mã liên kết KHÔNG bao giờ được ghi ra nhật ký.

.PARAMETER ExePath
  Đường dẫn tới tệp cài đặt (erp-assistant.exe, hoặc SVN-ERP-Assistant-<mã>.exe tải từ web). Bắt buộc. Có thể là đường dẫn chia sẻ (\\máy\thư mục\...).

.PARAMETER LinkCode
  Mã liên kết do web cấp (tuỳ chọn, sống 15 phút, dùng một lần): 16–512 ký tự A-Z a-z 0-9 _ -. Không có mã thì chỉ cài; người dùng liên kết sau.

.PARAMETER LogPath
  Tệp nhật ký.

.PARAMETER TimeoutSeconds
  Chờ tối đa bấy nhiêu giây cho bước cài đặt (mặc định 120).

.EXAMPLE
  .\Install-SvnErpAssistant.ps1 -ExePath '\\fileserver\apps\erp-assistant.exe'

.EXAMPLE
  .\Install-SvnErpAssistant.ps1 -ExePath 'C:\Temp\erp-assistant.exe' -LinkCode 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdE'

.NOTES
  Mã thoát: 0 thành công; 2 tham số sai (app); 3 không có thư mục dữ liệu người dùng; 4 không chép được tệp; 5 không ghi đè được bản cũ
  (bản cũ giữ nguyên); 6 không đăng ký được; 7 không chạy được bản đã cài; 10 không thấy ExePath; 11 mã liên kết sai dạng; 12 hết thời gian chờ;
  13 lỗi không xác định. Mã 0 nghĩa là đã cài và đã chạy app; việc liên kết bằng mã diễn ra ngay sau đó trong app (không báo ngược về đây).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ExePath,

    [string]$LinkCode,

    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'SVN ERP Assistant\install.log'),

    [ValidateRange(10, 1800)]
    [int]$TimeoutSeconds = 120
)

$ErrorActionPreference = 'Stop'

function Write-Log {
    param([string]$Message)
    try {
        $dir = Split-Path -Parent $LogPath
        if ($dir -and -not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
        Add-Content -LiteralPath $LogPath -Value ('{0:yyyy-MM-dd HH:mm:ss} {1}' -f (Get-Date), $Message) -Encoding UTF8
    } catch {
        # Không ghi được nhật ký thì vẫn tiếp tục cài.
    }
}

function Exit-With {
    param([int]$Code, [string]$Message)
    Write-Log "$Message (mã thoát $Code)"
    exit $Code
}

try {
    Write-Log "Bắt đầu cài trợ lý SVN ERP (người dùng $env:USERNAME, máy $env:COMPUTERNAME)"

    if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) {
        Exit-With 10 "Không thấy tệp cài đặt: $ExePath"
    }
    if ($ExePath -notmatch '\.exe$') {
        Exit-With 10 "Tệp cài đặt phải là .exe: $ExePath"
    }

    $arguments = @('--install', '--silent')
    if ($PSBoundParameters.ContainsKey('LinkCode') -and $LinkCode) {
        if ($LinkCode -notmatch '^[A-Za-z0-9_-]{16,512}$') {
            Exit-With 11 'Mã liên kết sai dạng (16–512 ký tự A-Z a-z 0-9 _ -).'
        }
        $arguments += @('--link-code', $LinkCode)
        Write-Log 'Có mã liên kết (không ghi giá trị).'
    } else {
        Write-Log 'Không có mã liên kết: chỉ cài.'
    }

    $process = Start-Process -FilePath $ExePath -ArgumentList $arguments -WindowStyle Hidden -PassThru
    if (-not $process.WaitForExit($TimeoutSeconds * 1000)) {
        try { $process.Kill() } catch { }
        Exit-With 12 "Hết thời gian chờ $TimeoutSeconds giây."
    }

    $code = $process.ExitCode
    if ($code -eq 0) {
        Exit-With 0 'Đã cài và chạy trợ lý SVN ERP.'
    }
    Exit-With $code "Cài đặt thất bại (xem bảng mã thoát trong phần NOTES)."
} catch {
    # Thông báo lỗi của PowerShell không chứa tham số của lệnh, nên không lộ mã liên kết.
    Exit-With 13 ("Lỗi không xác định: " + $_.Exception.Message)
}
