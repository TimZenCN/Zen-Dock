[Setup]
AppId={{83B0A10B-7E9F-4FA4-9A84-471BF74E257E}
AppName=Zen-Dock
AppVersion={#AppVersion}
AppPublisher=TimZenCN
AppPublisherURL=https://github.com/TimZenCN/Zen-Dock
DefaultDirName={localappdata}\Programs\Zen-Dock
DefaultGroupName=Zen-Dock
DisableProgramGroupPage=yes
PrivilegesRequired=lowest
ArchitecturesAllowed=x64os
ArchitecturesInstallIn64BitMode=x64os
MinVersion=10.0
OutputDir={#OutputDirectory}
OutputBaseFilename=Zen-Dock-Setup
SetupIconFile=..\shell\icon.ico
UninstallDisplayIcon={app}\Zen-Dock.exe
AppMutex=Local\Zen-Dock-Installed
Compression=lzma2
SolidCompression=yes
CloseApplications=yes
RestartApplications=no

[Files]
Source: "{#BundleDirectory}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs
Source: "{#Bootstrapper}"; DestName: "MicrosoftEdgeWebview2Setup.exe"; Flags: dontcopy

[InstallDelete]
; Remove obsolete files from previous PyInstaller bundles. This directory holds
; packaged libraries; user data lives outside {app}.
Type: filesandordirs; Name: "{app}\_internal"

[Icons]
Name: "{group}\Zen-Dock"; Filename: "{app}\Zen-Dock.exe"; WorkingDir: "{app}"
Name: "{group}\Zen-Dock CLI"; Filename: "{app}\open-cli.cmd"; WorkingDir: "{%USERPROFILE}"; IconFilename: "{app}\Zen-Dock.exe"

[Run]
Filename: "{app}\Zen-Dock.exe"; WorkingDir: "{app}"; Description: "Launch Zen-Dock"; Flags: nowait postinstall skipifsilent

[Code]
const
  WebView2Client = 'SOFTWARE\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  StartupKey = 'Software\Microsoft\Windows\CurrentVersion\Run';

function HasRuntimeAt(Root: Integer): Boolean;
var
  Version: String;
begin
  Result := RegQueryStringValue(Root, WebView2Client, 'pv', Version) and
            (Version <> '') and (Version <> '0.0.0.0');
end;

function HasWebView2: Boolean;
begin
  Result := HasRuntimeAt(HKLM32) or HasRuntimeAt(HKCU32) or HasRuntimeAt(HKCU64);
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  ResultCode: Integer;
begin
  Result := '';
  if HasWebView2 then
    Exit;
  ExtractTemporaryFile('MicrosoftEdgeWebview2Setup.exe');
  if not Exec(ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe'), '/silent /install', '',
              SW_HIDE, ewWaitUntilTerminated, ResultCode) then
    Result := 'Could not start the Microsoft WebView2 Runtime installer. Error: ' + IntToStr(ResultCode)
  else if not HasWebView2 then
    Result := 'Microsoft WebView2 Runtime is required. Install the Evergreen Runtime and run Setup again. Error: ' + IntToStr(ResultCode);
end;

procedure CurUninstallStepChanged(Step: TUninstallStep);
var
  StartupCommand, Expected, ScriptFile, ScriptCommand: String;
  Script: TArrayOfString;
  I: Integer;
begin
  if Step <> usUninstall then
    Exit;
  Expected := '"' + ExpandConstant('{app}\Zen-Dock.exe') + '" --hidden';
  if RegQueryStringValue(HKCU, StartupKey, 'Zen-Dock', StartupCommand) and
     (CompareText(StartupCommand, Expected) = 0) then
    RegDeleteValue(HKCU, StartupKey, 'Zen-Dock');
  ScriptFile := ExpandConstant('{userstartup}\Zen-Dock.vbs');
  ScriptCommand := 's.Run """' + ExpandConstant('{app}\Zen-Dock.exe') + '"" --hidden", 0, False';
  if LoadStringsFromFile(ScriptFile, Script) then
    for I := 0 to GetArrayLength(Script) - 1 do
      if CompareText(Trim(Script[I]), ScriptCommand) = 0 then
      begin
        DeleteFile(ScriptFile);
        Break;
      end;
end;
