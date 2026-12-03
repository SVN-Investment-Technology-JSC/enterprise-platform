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

  Máy chưa có WebView2 Runtime (Windows 10 cũ): app tự tải bộ cài Evergreen của Microsoft. Máy không ra Internet được thì đưa bản
  Evergreen Standalone (MicrosoftEdgeWebView2RuntimeInstallerX64.exe, tải từ trang WebView2 của Microsoft) qua -WebView2Installer:
  script cài nó trước (im lặng, theo người dùng nếu không có quyền quản trị).

  Ghi nhật ký vào -LogPath (mặc định %LOCALAPPDATA%\SVN ERP Assistant\install.log). Mã liên kết KHÔNG bao giờ được ghi ra nhật ký.

.PARAMETER ExePath
  Đường dẫn tới tệp cài đặt (erp-assistant.exe, hoặc SVN-ERP-Assistant-<mã>.exe tải từ web). Bắt buộc. Có thể là đường dẫn chia sẻ (\\máy\thư mục\...).

.PARAMETER LinkCode
  Mã liên kết do web cấp (tuỳ chọn, sống 15 phút, dùng một lần): 16–512 ký tự A-Z a-z 0-9 _ -. Không có mã thì chỉ cài; người dùng liên kết sau.

.PARAMETER WebView2Installer
  (Tuỳ chọn) Đường dẫn bộ cài WebView2 Runtime offline (Evergreen Standalone) dùng khi máy chưa có runtime.

.PARAMETER LogPath
  Tệp nhật ký.

.PARAMETER TimeoutSeconds
  Chờ tối đa bấy nhiêu giây cho bước cài đặt (mặc định 900: bước cài có thể phải tải và cài WebView2).

.EXAMPLE
  .\Install-SvnErpAssistant.ps1 -ExePath '\\fileserver\apps\erp-assistant.exe'

.EXAMPLE
  .\Install-SvnErpAssistant.ps1 -ExePath '\\fileserver\apps\erp-assistant.exe' -WebView2Installer '\\fileserver\apps\MicrosoftEdgeWebView2RuntimeInstallerX64.exe'

.EXAMPLE
  .\Install-SvnErpAssistant.ps1 -ExePath 'C:\Temp\erp-assistant.exe' -LinkCode 'AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcdE'

.NOTES
  Mã thoát: 0 thành công; 2 tham số sai (app); 3 không có thư mục dữ liệu người dùng; 4 không chép được tệp; 5 không ghi đè được bản cũ
  (bản cũ giữ nguyên); 6 không đăng ký được; 7 không chạy được bản đã cài; 8 đã cài và chạy app nhưng máy chưa có WebView2 (cài không
  được: app chạy chế độ rút gọn, chat mở bằng trình duyệt); 9 Windows không hỗ trợ (cần Windows 10/11); 10 không thấy ExePath; 11 mã
  liên kết sai dạng; 12 hết thời gian chờ; 13 lỗi không xác định; 14 không thấy tệp -WebView2Installer. Mã 0 nghĩa là đã cài và đã chạy app; việc liên kết bằng mã diễn ra ngay sau đó trong app (không báo ngược về đây).
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$ExePath,

    [string]$LinkCode,

    [string]$WebView2Installer,

    [string]$LogPath = (Join-Path $env:LOCALAPPDATA 'SVN ERP Assistant\install.log'),

    [ValidateRange(10, 3600)]
    [int]$TimeoutSeconds = 900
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

# WebView2 Runtime đã cài chưa (registry EdgeUpdate, per-machine và per-user; "pv" rỗng hoặc 0.0.0.0 là chưa).
function Test-WebView2 {
    $guid = '{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}'
    $keys = @(
        "HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\$guid",
        "HKLM:\SOFTWARE\Microsoft\EdgeUpdate\Clients\$guid",
        "HKCU:\Software\Microsoft\EdgeUpdate\Clients\$guid"
    )
    foreach ($key in $keys) {
        try {
            $pv = (Get-ItemProperty -LiteralPath $key -Name pv -ErrorAction Stop).pv
            if ($pv -and $pv -ne '0.0.0.0') { return $pv }
        } catch { }
    }
    return $null
}

function Exit-With {
    param([int]$Code, [string]$Message)
    Write-Log "$Message (mã thoát $Code)"
    exit $Code
}

try {
    Write-Log "Bắt đầu cài trợ lý SVN ERP (người dùng $env:USERNAME, máy $env:COMPUTERNAME)"

    $os = [Environment]::OSVersion.Version
    $build = try { (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion' -ErrorAction Stop).CurrentBuildNumber } catch { $os.Build }
    Write-Log "Windows $($os.Major).$($os.Minor) build $build"
    if ($os.Major -lt 10) {
        Exit-With 9 'Không hỗ trợ Windows này (cần Windows 10 hoặc Windows 11).'
    }

    $runtime = Test-WebView2
    if ($runtime) {
        Write-Log "WebView2 Runtime đã có: $runtime"
    } elseif ($WebView2Installer) {
        if (-not (Test-Path -LiteralPath $WebView2Installer -PathType Leaf)) {
            Exit-With 14 "Không thấy bộ cài WebView2: $WebView2Installer"
        }
        Write-Log "Chưa có WebView2 Runtime: cài từ $WebView2Installer"
        $wv = Start-Process -FilePath $WebView2Installer -ArgumentList @('/silent', '/install') -WindowStyle Hidden -PassThru
        if (-not $wv.WaitForExit(600000)) {
            try { $wv.Kill() } catch { }
            Write-Log 'Bộ cài WebView2 chạy quá 10 phút, bỏ qua (app sẽ tự thử cài).'
        } else {
            Write-Log "Bộ cài WebView2 kết thúc với mã $($wv.ExitCode); runtime: $(Test-WebView2)"
        }
    } else {
        Write-Log 'Chưa có WebView2 Runtime: app sẽ tự tải bộ cài của Microsoft (cần Internet).'
    }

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
    if ($code -eq 8) {
        Exit-With 8 'Đã cài và chạy trợ lý, nhưng máy chưa có WebView2 Runtime (chat sẽ mở bằng trình duyệt). Cài WebView2 Standalone qua -WebView2Installer.'
    }
    if ($code -eq 9) {
        Exit-With 9 'Không hỗ trợ Windows này (cần Windows 10 hoặc Windows 11).'
    }
    Exit-With $code "Cài đặt thất bại (xem bảng mã thoát trong phần NOTES)."
} catch {
    # Thông báo lỗi của PowerShell không chứa tham số của lệnh, nên không lộ mã liên kết.
    Exit-With 13 ("Lỗi không xác định: " + $_.Exception.Message)
}
