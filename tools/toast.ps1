param(
  [Parameter(Mandatory = $true)][string]$Title,
  [Parameter(Mandatory = $true)][string]$Body
)

# MG 后台任务完成提示。PS 5.1 + WinRT toast（pwsh 7 没有 WinRT 投影，必须走 powershell.exe）。
# 失败一律静默退出 0：通知弹不出来不该影响任务本身的结论。

try {
  [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType = WindowsRuntime] > $null
  [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType = WindowsRuntime] > $null

  $template = [Windows.UI.Notifications.ToastNotificationManager]::GetTemplateContent(
    [Windows.UI.Notifications.ToastTemplateType]::ToastText02
  )
  $texts = $template.GetElementsByTagName('text')
  $null = $texts.Item(0).AppendChild($template.CreateTextNode($Title))
  $null = $texts.Item(1).AppendChild($template.CreateTextNode($Body))

  $toast = [Windows.UI.Notifications.ToastNotification]::new($template)
  $notifier = [Windows.UI.Notifications.ToastNotificationManager]::CreateToastNotifier('MG')
  $notifier.Show($toast)
  exit 0
} catch {
  exit 0
}
