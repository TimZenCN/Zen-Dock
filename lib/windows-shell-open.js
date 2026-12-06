// Windows Script Host runs this helper once for the entire list.
var shell = new ActiveXObject('Shell.Application');
var files = new ActiveXObject('Scripting.FileSystemObject');
var failed = false;
var prefix = 'shell:AppsFolder\\';

for (var i = 0; i < WScript.Arguments.length; i++) {
  var target = WScript.Arguments.Item(i);
  try {
    if (target.toLowerCase().indexOf(prefix.toLowerCase()) === 0) {
      var apps = shell.NameSpace('shell:AppsFolder');
      var app = apps && apps.ParseName(target.slice(prefix.length));
      if (!app) throw new Error('Windows app not found');
      app.InvokeVerb();
    } else if (files.FolderExists(target)) {
      shell.ShellExecute(target, '', '', 'open', 1);
    } else {
      if (!files.FileExists(target)) throw new Error('File or folder not found');
      shell.ShellExecute(target, '', files.GetParentFolderName(target), 'open', 1);
    }
  } catch (error) {
    failed = true;
    WScript.Echo(target + ': ' + (error.description || error.message));
  }
}

WScript.Quit(failed ? 1 : 0);
