# 生成应用图标（PNG + ICO），不依赖任何外部工具。
# 用法: powershell -File make-icons.ps1

Add-Type -AssemblyName System.Drawing

$dir = Split-Path -Parent $MyInvocation.MyCommand.Path

function New-IconBitmap([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::AntiAlias
  $g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
  $g.Clear([System.Drawing.Color]::Transparent)

  # 圆角方形底 + 蓝色渐变
  $rect = New-Object System.Drawing.Rectangle 0, 0, $size, $size
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $r = [int]($size * 0.22)
  $path.AddArc(0, 0, $r, $r, 180, 90)
  $path.AddArc($size - $r, 0, $r, $r, 270, 90)
  $path.AddArc($size - $r, $size - $r, $r, $r, 0, 90)
  $path.AddArc(0, $size - $r, $r, $r, 90, 90)
  $path.CloseFigure()

  $brush = New-Object System.Drawing.Drawing2D.LinearGradientBrush `
    $rect, ([System.Drawing.Color]::FromArgb(76, 141, 255)), `
    ([System.Drawing.Color]::FromArgb(112, 72, 232)), 45
  $g.FillPath($brush, $path)

  # 箭头符号（表示「转发 / 代理」）
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::White), ([float]($size * 0.11))
  $pen.StartCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.EndCap = [System.Drawing.Drawing2D.LineCap]::Round
  $pen.LineJoin = [System.Drawing.Drawing2D.LineJoin]::Round
  $m = [float]($size * 0.28)
  $g.DrawLines($pen, @(
    (New-Object System.Drawing.PointF ($size * 0.30), ($size * 0.52)),
    (New-Object System.Drawing.PointF ($size * 0.52), ($size * 0.52)),
    (New-Object System.Drawing.PointF ($size * 0.52), ($size * 0.34)),
    (New-Object System.Drawing.PointF ($size * 0.70), ($size * 0.52)),
    (New-Object System.Drawing.PointF ($size * 0.52), ($size * 0.70)),
    (New-Object System.Drawing.PointF ($size * 0.52), ($size * 0.52)),
    (New-Object System.Drawing.PointF ($size * 0.30), ($size * 0.52))
  ))

  $g.Dispose()
  $brush.Dispose()
  $pen.Dispose()
  return $bmp
}

# 512 PNG（Linux 用）
$big = New-IconBitmap 512
$pngPath = Join-Path $dir 'icon.png'
$big.Save($pngPath, [System.Drawing.Imaging.ImageFormat]::Png)

# ICO：把 16/32/48/64/128/256 尺寸的 PNG 拼进 ICO 容器
$sizes = @(16, 32, 48, 64, 128, 256)
$entries = @()
foreach ($s in $sizes) {
  $bmp = New-IconBitmap $s
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $entries += ,@($s, $ms.ToArray())
  $bmp.Dispose()
  $ms.Dispose()
}

$icoPath = Join-Path $dir 'icon.ico'
$fs = [System.IO.File]::Create($icoPath)
$bw = New-Object System.IO.BinaryWriter $fs

$bw.Write([UInt16]0)      # reserved
$bw.Write([UInt16]1)      # type = icon
$bw.Write([UInt16]$entries.Count)

$offset = 6 + 16 * $entries.Count
foreach ($e in $entries) {
  $size = $e[0]
  $data = $e[1]
  $bw.Write([Byte]($(if ($size -ge 256) { 0 } else { $size })))
  $bw.Write([Byte]($(if ($size -ge 256) { 0 } else { $size })))
  $bw.Write([Byte]0)
  $bw.Write([Byte]0)
  $bw.Write([UInt16]1)
  $bw.Write([UInt16]32)
  $bw.Write([UInt32]$data.Length)
  $bw.Write([UInt32]$offset)
  $offset += $data.Length
}
foreach ($e in $entries) {
  $bw.Write($e[1])
}
$bw.Flush()
$bw.Dispose()
$fs.Dispose()

$big.Dispose()
Write-Output "icon.png  -> $pngPath"
Write-Output "icon.ico  -> $icoPath"
