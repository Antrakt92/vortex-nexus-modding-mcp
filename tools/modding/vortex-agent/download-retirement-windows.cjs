'use strict';

const path = require('node:path').win32;
const {createHash} = require('node:crypto');
const {spawn} = require('node:child_process');

const native = String.raw`
using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class VortexDownloadRetirement {
    private const uint Read = 0x80000000, Delete = 0x00010000, ReadAttributes = 0x80, WriteDac = 0x00040000;
    private const uint OpenReparsePoint = 0x00200000, BackupSemantics = 0x02000000;
    private const uint ReparsePoint = 0x400, DirectoryBit = 0x10, ShareRead = 1, ShareWrite = 2;
    private const uint FileSystemPath = 0x80058000;
    private const int RecycledWithoutChildren = 0x00270008;

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInfo {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
        public uint Volume, SizeHigh, SizeLow, Links, IdHigh, IdLow;
        public string NodeId {
            get { return Volume.ToString(CultureInfo.InvariantCulture) + ":" +
                    (((ulong)IdHigh << 32) | IdLow).ToString(CultureInfo.InvariantCulture); }
        }
        public long Size { get { return ((long)SizeHigh << 32) | SizeLow; } }
    }

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
    private static extern SafeFileHandle CreateFileW(string path, uint access, uint share, IntPtr security,
                                                    uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInfo info);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
    private static extern uint GetFinalPathNameByHandleW(SafeFileHandle file, StringBuilder name, uint capacity, uint flags);
    [DllImport("kernel32.dll", SetLastError=true)]
    private static extern bool SetFileInformationByHandle(SafeFileHandle file, int property, IntPtr info, uint size);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
    private static extern uint GetFileAttributesW(string path);

    [StructLayout(LayoutKind.Sequential)]
    private struct SecurityAttributes {
        public int Length;
        public IntPtr Descriptor;
        [MarshalAs(UnmanagedType.Bool)] public bool InheritHandle;
    }

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
    private static extern bool CreateDirectoryW(string path, ref SecurityAttributes attributes);
    [DllImport("kernel32.dll")] private static extern IntPtr LocalFree(IntPtr pointer);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true, ExactSpelling=true)]
    private static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string sddl, uint version,
                                                                                     out IntPtr descriptor, out uint size);
    [DllImport("advapi32.dll", SetLastError=true)]
    private static extern bool GetSecurityDescriptorDacl(IntPtr descriptor, out bool present, out IntPtr dacl, out bool defaulted);
    [DllImport("advapi32.dll")] private static extern uint SetSecurityInfo(SafeFileHandle file, uint type, uint information,
                                                                         IntPtr owner, IntPtr group, IntPtr dacl, IntPtr sacl);

    [ComImport, Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellItem {
        [PreserveSig] int BindToHandler(IntPtr context, ref Guid handler, ref Guid iid, out ITransferSource result);
        [PreserveSig] int GetParent(out IShellItem item);
        [PreserveSig] int GetDisplayName(uint flags, out IntPtr name);
    }

    [ComImport, Guid("00adb003-bde9-45c6-8e29-d09f9353e108"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface ITransferSource {
        // These slots precede RecycleItem in the native vtable.
        [PreserveSig] int Advise(IntPtr sink, out uint cookie);
        [PreserveSig] int Unadvise(uint cookie);
        [PreserveSig] int SetProperties(IntPtr properties);
        [PreserveSig] int OpenItem(IShellItem item, uint flags, ref Guid iid, out IntPtr result);
        [PreserveSig] int MoveItem(IShellItem item, IShellItem destination, [MarshalAs(UnmanagedType.LPWStr)] string name,
                                   uint flags, out IShellItem result);
        [PreserveSig] int RecycleItem(IShellItem item, IShellItem destination, uint flags, out IShellItem result);
    }

    [DllImport("shell32.dll", CharSet=CharSet.Unicode, ExactSpelling=true)]
    private static extern int SHCreateItemFromParsingName(string path, IntPtr context, ref Guid iid, out IShellItem item);
    [DllImport("shell32.dll", ExactSpelling=true)]
    private static extern int SHGetKnownFolderItem(ref Guid folder, uint flags, IntPtr token, ref Guid iid, out IShellItem item);

    private static void Check(bool allowed, string code) {
        if (!allowed) throw new InvalidOperationException(code);
    }

    private static bool SamePath(string first, string second) {
        return String.Equals(first, second, StringComparison.OrdinalIgnoreCase);
    }

    private static string CanonicalLocal(string value) {
        Check(value != null && value.Length >= 4 && value.Length <= 248 && value[1] == ':' && value[2] == '\\'
              && String.Equals(value, Path.GetFullPath(value), StringComparison.Ordinal), "INVALID_PATH");
        DriveInfo drive = new DriveInfo(Path.GetPathRoot(value));
        Check(drive.DriveType == DriveType.Fixed && drive.DriveFormat == "NTFS", "LOCAL_NTFS_REQUIRED");
        return value;
    }

    private static SafeFileHandle Open(string value, uint access, uint share, uint flags) {
        SafeFileHandle file = CreateFileW(value, access, share, IntPtr.Zero, 3, OpenReparsePoint | flags, IntPtr.Zero);
        if (file.IsInvalid) {
            file.Dispose();
            throw new InvalidOperationException("HANDLE_UNAVAILABLE");
        }
        return file;
    }

    private static FileInfo Inspect(SafeFileHandle handle) {
        FileInfo info;
        Check(GetFileInformationByHandle(handle, out info) && (info.Attributes & ReparsePoint) == 0
              && (info.IdHigh != 0 || info.IdLow != 0), "HANDLE_IDENTITY_UNAVAILABLE");
        return info;
    }

    private static string ActualPath(SafeFileHandle handle) {
        var name = new StringBuilder(512);
        uint length = GetFinalPathNameByHandleW(handle, name, (uint)name.Capacity, 0);
        string actual = name.ToString();
        Check(length > 0 && length < name.Capacity && actual.StartsWith(@"\\?\", StringComparison.Ordinal), "HANDLE_PATH_UNAVAILABLE");
        return actual.Substring(4);
    }

    private sealed class DirectoryPins : IDisposable {
        private readonly Dictionary<string, SafeFileHandle> handles = new Dictionary<string, SafeFileHandle>(StringComparer.OrdinalIgnoreCase);
        public FileInfo Hold(string directory) {
            SafeFileHandle handle;
            if (handles.TryGetValue(directory, out handle)) return Inspect(handle);
            string parent = Path.GetDirectoryName(directory);
            if (parent != null) Hold(parent);
            handle = Open(directory, ReadAttributes, ShareRead | ShareWrite, BackupSemantics);
            handles.Add(directory, handle);
            FileInfo info = Inspect(handle);
            Check((info.Attributes & DirectoryBit) != 0 && SamePath(directory, ActualPath(handle)), "DIRECTORY_CHANGED");
            return info;
        }
        public void Dispose() {
            foreach (SafeFileHandle handle in handles.Values) handle.Dispose();
        }
    }

    private static SecurityIdentifier CurrentUser() {
        using (WindowsIdentity identity = WindowsIdentity.GetCurrent()) {
            SecurityIdentifier sid = identity.User;
            Check(sid != null && !sid.IsWellKnown(WellKnownSidType.LocalSystemSid)
                  && !sid.IsWellKnown(WellKnownSidType.AnonymousSid), "USER_CONTEXT_UNAVAILABLE");
            return sid;
        }
    }

    private const AccessControlSections AclSections = AccessControlSections.Owner | AccessControlSections.Access;

    private static void CheckPrivateAcl(FileSystemSecurity acl, SecurityIdentifier sid, string prefix) {
        Check(sid.Equals(acl.GetOwner(typeof(SecurityIdentifier))), prefix + "_WRONG_OWNER");
        Check(acl.AreAccessRulesProtected, prefix + "_ACL_NOT_PROTECTED");
        const FileSystemRights canChange = FileSystemRights.Write | FileSystemRights.Delete | FileSystemRights.DeleteSubdirectoriesAndFiles
            | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
        foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier))) {
            if (rule.AccessControlType != AccessControlType.Allow || (rule.PropagationFlags & PropagationFlags.InheritOnly) != 0
                || (rule.FileSystemRights & canChange) == 0) continue;
            var owner = (SecurityIdentifier)rule.IdentityReference;
            Check(sid.Equals(owner) || owner.IsWellKnown(WellKnownSidType.LocalSystemSid)
                  || owner.IsWellKnown(WellKnownSidType.BuiltinAdministratorsSid), prefix + "_SHARED_WRITE");
        }
    }

    private static void CreateHeldDirectory(string directory, SecurityIdentifier sid) {
        // Create the directory and set its protected ACL atomically. Never
        // accept or rewrite ACLs on a preexisting object at the proposed path.
        string sddl = "O:" + sid.Value + "D:P(A;OICI;FA;;;" + sid.Value + ")(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)";
        IntPtr descriptor;
        uint descriptorSize;
        Check(ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out descriptor, out descriptorSize), "HELD_ACL_UNAVAILABLE");
        try {
            var attributes = new SecurityAttributes {
                Length = Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor = descriptor, InheritHandle = false,
            };
            bool created = CreateDirectoryW(directory, ref attributes);
            int error = Marshal.GetLastWin32Error();
            if (!created && (error == 80 || error == 183)) throw new InvalidOperationException("HELD_DIRECTORY_EXISTS");
            Check(created, "HELD_DIRECTORY_CREATE_REFUSED");
        } finally { LocalFree(descriptor); }
    }

    private static void ProtectHeldFile(SafeFileHandle file, SecurityIdentifier sid) {
        // A same-volume rename can retain the Downloads DACL. Restrict the
        // moved object through the pinned handle before releasing it to Shell.
        string sddl = "D:P(A;;FA;;;" + sid.Value + ")(A;;FA;;;SY)(A;;FA;;;BA)";
        IntPtr descriptor;
        uint descriptorSize;
        Check(ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl, 1, out descriptor, out descriptorSize), "HELD_ACL_UNAVAILABLE");
        try {
            IntPtr dacl;
            bool present, defaulted;
            Check(GetSecurityDescriptorDacl(descriptor, out present, out dacl, out defaulted) && present && dacl != IntPtr.Zero,
                  "HELD_ACL_UNAVAILABLE");
            // SE_FILE_OBJECT, PROTECTED_DACL_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION.
            Check(SetSecurityInfo(file, 1, 0x80000004, IntPtr.Zero, IntPtr.Zero, dacl, IntPtr.Zero) == 0, "HELD_FILE_ACL_REFUSED");
        } finally { LocalFree(descriptor); }
    }

    private static bool IsAbsent(string file) {
        if (GetFileAttributesW(file) != UInt32.MaxValue) return false;
        int error = Marshal.GetLastWin32Error();
        return error == 2 || error == 3;
    }

    private static void Verify(SafeFileHandle handle, string path, long size, string node) {
        FileInfo before = Inspect(handle);
        string actual = ActualPath(handle);
        Check((before.Attributes & DirectoryBit) == 0 && before.Links == 1 && before.Size == size && before.NodeId == node
              && SamePath(path, actual) && Path.GetFileName(path) == Path.GetFileName(actual), "FILE_IDENTITY_CHANGED");
    }

    private static void CheckBytes(FileStream stream, string sha256) {
        using (SHA256 hash = SHA256.Create()) {
            string actual = BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "").ToLowerInvariant();
            Check(actual == sha256, "FILE_SHA256_CHANGED");
        }
    }

    private static void Rename(SafeFileHandle handle, string target) {
        Check(IntPtr.Size == 8, "WINDOWS_X64_REQUIRED");
        byte[] name = Encoding.Unicode.GetBytes(target);
        // FILE_RENAME_INFO on x64: BOOL/padding, RootDirectory, FileNameLength, WCHAR[].
        byte[] data = new byte[20 + name.Length + 2];
        Buffer.BlockCopy(BitConverter.GetBytes(name.Length), 0, data, 16, 4);
        Buffer.BlockCopy(name, 0, data, 20, name.Length);
        IntPtr pointer = Marshal.AllocHGlobal(data.Length);
        try {
            Marshal.Copy(data, 0, pointer, data.Length);
            bool moved = SetFileInformationByHandle(handle, 3, pointer, (uint)data.Length);
            int error = Marshal.GetLastWin32Error();
            if (!moved && (error == 80 || error == 183)) throw new InvalidOperationException("STAGE_DESTINATION_EXISTS");
            Check(moved, "STAGE_RENAME_REFUSED");
        } finally { Marshal.FreeHGlobal(pointer); }
    }

    public static string Stage(string source, string held, long size, string sha256, string node) {
        source = CanonicalLocal(source);
        held = CanonicalLocal(held);
        string sourceParent = Path.GetDirectoryName(source);
        Check(!SamePath(held, sourceParent), "STAGE_DESTINATION_INVALID");
        string target = CanonicalLocal(Path.Combine(held, Path.GetFileName(source)));
        using (var pins = new DirectoryPins()) {
            FileInfo sourceRoot = pins.Hold(sourceParent), baseRoot = pins.Hold(Path.GetDirectoryName(held));
            Check(sourceRoot.Volume == baseRoot.Volume, "STAGE_CROSS_VOLUME");
            Check(IsAbsent(held), "HELD_DIRECTORY_EXISTS");
            SecurityIdentifier sid = CurrentUser();
            using (SafeFileHandle file = Open(source, Read | Delete | WriteDac, ShareRead, 0))
            using (var stream = new FileStream(file, FileAccess.Read, 65536, false)) {
                Verify(file, source, size, node);
                Check(sid.Equals(stream.GetAccessControl().GetOwner(typeof(SecurityIdentifier))), "SOURCE_FILE_WRONG_OWNER");
                CheckBytes(stream, sha256);
                Verify(file, source, size, node);
                CreateHeldDirectory(held, sid);
                Check(pins.Hold(held).Volume == sourceRoot.Volume, "STAGE_CROSS_VOLUME");
                CheckPrivateAcl(System.IO.Directory.GetAccessControl(held, AclSections), sid, "HELD_DIRECTORY");
                Check(IsAbsent(target), "STAGE_DESTINATION_EXISTS");
                Rename(file, target);
                Verify(file, target, size, node);
                ProtectHeldFile(file, sid);
                CheckPrivateAcl(stream.GetAccessControl(), sid, "HELD_FILE");
                Check(IsAbsent(source), "STAGE_SOURCE_REAPPEARED");
            }
        }
        return target;
    }

    private static string ItemPath(IShellItem item) {
        IntPtr value;
        Check(item.GetDisplayName(FileSystemPath, out value) == 0 && value != IntPtr.Zero, "BIN_ITEM_PATH_UNAVAILABLE");
        try { return Marshal.PtrToStringUni(value); }
        finally { Marshal.FreeCoTaskMem(value); }
    }

    private static void VerifyBinItem(string path, string original, long size, string sha256, string node, string sid) {
        string root = Path.Combine(Path.GetPathRoot(original), "$Recycle.Bin", sid);
        string leaf = Path.GetFileName(path);
        Check(SamePath(Path.GetDirectoryName(path), root) && leaf.StartsWith("$R", StringComparison.Ordinal)
              && leaf.Length > 2, "BIN_ITEM_WRONG_LOCATION");
        string record = Path.Combine(root, "$I" + leaf.Substring(2));
        using (var pins = new DirectoryPins()) {
            pins.Hold(root);
            using (SafeFileHandle metadata = Open(record, Read, ShareRead, 0))
            using (var stream = new FileStream(metadata, FileAccess.Read, 4096, false)) {
                FileInfo info = Inspect(metadata);
                Check((info.Attributes & DirectoryBit) == 0 && info.Links == 1 && info.Size >= 30 && info.Size <= 32768
                      && SamePath(ActualPath(metadata), record), "BIN_METADATA_UNVERIFIABLE");
                using (var reader = new BinaryReader(stream, Encoding.Unicode, true)) {
                    long version = reader.ReadInt64();
                    Check(reader.ReadInt64() == size && reader.ReadInt64() > 0, "BIN_METADATA_UNVERIFIABLE");
                    int count = version == 2 ? reader.ReadInt32() : version == 1 ? 260 : 0;
                    Check(count > 0 && count <= 16384 && count * 2 <= stream.Length - stream.Position, "BIN_METADATA_UNVERIFIABLE");
                    string saved = Encoding.Unicode.GetString(reader.ReadBytes(count * 2)).TrimEnd('\0');
                    Check(SamePath(saved, original) && Path.GetFileName(saved) == Path.GetFileName(original), "BIN_ORIGIN_MISMATCH");
                }
            }
            using (SafeFileHandle retained = Open(path, Read, ShareRead, 0))
            using (var stream = new FileStream(retained, FileAccess.Read, 65536, false)) {
                Verify(retained, path, size, node);
                CheckBytes(stream, sha256);
                Verify(retained, path, size, node);
            }
        }
    }

    public static string Recycle(string file, long size, string sha256, string node) {
        file = CanonicalLocal(file);
        string parent = Path.GetDirectoryName(file);
        SecurityIdentifier sid = CurrentUser();
        var itemIid = new Guid("43826d1e-e718-42ee-bc55-a1e261c37bfe");
        var transferIid = new Guid("00adb003-bde9-45c6-8e29-d09f9353e108");
        var transferHandler = new Guid("d5e346a1-f753-4932-b403-4574800e2498");
        var binId = new Guid("b7534046-3ecb-4c18-be4e-64cd4cb7d6ac");
        IShellItem shellItem = null, folder = null, bin = null, destination = null;
        ITransferSource transfer = null;
        using (var pins = new DirectoryPins()) {
            pins.Hold(parent);
            CheckPrivateAcl(System.IO.Directory.GetAccessControl(parent, AclSections), sid, "HELD_DIRECTORY");
            try {
                using (SafeFileHandle source = Open(file, Read, ShareRead, 0))
                using (var stream = new FileStream(source, FileAccess.Read, 65536, false)) {
                    Verify(source, file, size, node);
                    CheckPrivateAcl(stream.GetAccessControl(), sid, "HELD_FILE");
                    CheckBytes(stream, sha256);
                    Check(SHCreateItemFromParsingName(file, IntPtr.Zero, ref itemIid, out shellItem) == 0 && shellItem != null
                          && SamePath(ItemPath(shellItem), file), "SHELL_SOURCE_UNAVAILABLE");
                    Check(shellItem.GetParent(out folder) == 0 && folder != null && SamePath(ItemPath(folder), parent), "SHELL_PARENT_UNAVAILABLE");
                    Check(folder.BindToHandler(IntPtr.Zero, ref transferHandler, ref transferIid, out transfer) == 0 && transfer != null,
                          "RECYCLE_HANDLER_UNAVAILABLE");
                    Check(SHGetKnownFolderItem(ref binId, 0, IntPtr.Zero, ref itemIid, out bin) == 0 && bin != null, "BIN_UNAVAILABLE");
                    Verify(source, file, size, node);
                }
                // The Shell must open the path for deletion. This is safe only
                // in the caller's exclusive held directory pinned above.
                int result = transfer.RecycleItem(shellItem, bin, 0, out destination);
                Check((result == 0 || result == RecycledWithoutChildren) && destination != null, "RECYCLE_DESTINATION_UNCONFIRMED");
                Check(IsAbsent(file), "RECYCLE_SOURCE_REAPPEARED");
                VerifyBinItem(ItemPath(destination), file, size, sha256, node, sid.Value);
                Check(IsAbsent(file), "RECYCLE_SOURCE_REAPPEARED");
                return result == 0 ? "S_OK" : "COPYENGINE_S_DONT_PROCESS_CHILDREN";
            } finally {
                foreach (object value in new object[] { destination, bin, transfer, folder, shellItem }) {
                    if (value != null && Marshal.IsComObject(value)) Marshal.ReleaseComObject(value);
                }
            }
        }
    }
}
`;

const nativeSHA256 = createHash('sha256').update(native).digest('hex');
const script = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = [Text.UTF8Encoding]::new($false,$true)
[Console]::OutputEncoding = $utf8
try {
    $inputReader = [IO.StreamReader]::new([Console]::OpenStandardInput(),$utf8)
    $message = ConvertFrom-Json -InputObject $inputReader.ReadToEnd()
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $sourceDigest = [BitConverter]::ToString($sha.ComputeHash($utf8.GetBytes([string]$message.native))).Replace('-','').ToLowerInvariant() }
    finally { $sha.Dispose() }
    if ($sourceDigest -cne '${nativeSHA256}') { throw 'HELPER_SOURCE_CHANGED' }
    Add-Type -TypeDefinition $message.native -Language CSharp -ErrorAction Stop
    $request = $message.request
    if ($request.action -ceq 'stage') {
        $answer = [VortexDownloadRetirement]::Stage($request.file,$request.heldDirectory,[long]$request.size,$request.sha256,$request.sourceNodeId)
        $response = @{ value = $answer }
    } elseif ($request.action -ceq 'recycle') {
        $answer = [VortexDownloadRetirement]::Recycle($request.file,[long]$request.size,$request.sha256,$request.sourceNodeId)
        $response = @{ value = $answer }
    } else { throw 'HELPER_INVALID_MODE' }
    [Console]::WriteLine((ConvertTo-Json -Compress -InputObject $response))
} catch {
    $errorCode = $_.Exception.GetBaseException().Message
    if ($errorCode -cnotmatch '^[A-Z0-9_]{1,70}$') { $errorCode = 'NATIVE_UNVERIFIABLE' }
    [Console]::WriteLine((ConvertTo-Json -Compress -InputObject @{ error = $errorCode }))
    exit 1
}
`;

function check(ok, code) {
  if (!ok) throw Error(`DOWNLOAD_RETIRE_WINDOWS_${code}`);
}

function literal(file) {
  check(typeof file==='string' && /^[A-Z]:\\[^<>:"|?*\x00-\x1f]+$/i.test(file) && file.length<=248
    && path.normalize(file)===file && !file.endsWith('\\') && file.slice(3).split('\\').every(part=>
      !/[ .]$/.test(part) && !/^(?:con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])\s*(?:\.|$)/i.test(part)), 'INVALID_PATH');
  return file;
}

function parameters(action, file, sha256, size, sourceNodeId) {
  check(typeof sha256==='string' && /^[a-f0-9]{64}$/.test(sha256) && Number.isSafeInteger(size)
    && size>0 && size<=16*1024**3 && typeof sourceNodeId==='string' && /^\d{1,20}:\d{1,20}$/.test(sourceNodeId), 'INVALID_FILE_PIN');
  return {action,file:literal(file),sha256,size,sourceNodeId};
}

async function invoke(request) {
  check(process.platform==='win32' && process.arch==='x64', 'PLATFORM_UNSUPPORTED');
  const systemRoot = literal(process.env.SystemRoot);
  const executable = path.join(systemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
  const input = JSON.stringify({native,request});
  return new Promise((resolve,reject)=>{
    const child = spawn(executable,['-NoLogo','-NoProfile','-NonInteractive','-STA','-EncodedCommand',
      Buffer.from(script,'utf16le').toString('base64')],{windowsHide:true,stdio:['pipe','pipe','ignore']});
    const output = [];
    let byteCount=0, failed=false;
    const deadline = setTimeout(()=>{
      failed=true;
      child.kill();
    },300000);
    child.stdout.on('data',data=>{
      byteCount+=data.length;
      if (byteCount>8192) { failed=true; child.kill(); }
      else output.push(data);
    });
    child.on('error',()=>{failed=true;});
    child.stdin.on('error',()=>{failed=true;});
    child.on('close',code=>{
      clearTimeout(deadline);
      let answer;
      try { answer=JSON.parse(Buffer.concat(output).toString('utf8')); } catch { failed=true; }
      if (failed) reject(Error('DOWNLOAD_RETIRE_WINDOWS_HELPER_UNCERTAIN'));
      else if (code===0 && typeof answer?.value==='string') resolve(answer.value);
      else if (code===1 && /^[A-Z0-9_]{1,70}$/.test(answer?.error ?? '')) reject(Error(`DOWNLOAD_RETIRE_WINDOWS_${answer.error}`));
      else reject(Error('DOWNLOAD_RETIRE_WINDOWS_HELPER_UNCERTAIN'));
    });
    child.stdin.end(input,'utf8');
  });
}

async function stage({source,heldDirectory,sha256,size,sourceNodeId}) {
  const request = {...parameters('stage',source,sha256,size,sourceNodeId),heldDirectory:literal(heldDirectory)};
  const file = await invoke(request);
  check(file===path.join(heldDirectory,path.basename(source)), 'STAGE_RESULT_CHANGED');
  return {file,sha256,size,sourceNodeId,stageVerified:true};
}

async function recycle({file,sha256,size,sourceNodeId}) {
  const result = await invoke(parameters('recycle',file,sha256,size,sourceNodeId));
  check(['S_OK','COPYENGINE_S_DONT_PROCESS_CHILDREN'].includes(result), 'RECYCLE_RESULT_CHANGED');
  return {file,sha256,size,sourceNodeId,recycled:true,recycleEntryVerified:true,nativeResult:result};
}

module.exports = {stage,recycle};
