[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [ValidateSet('list', 'probe', 'capture', 'stop', 'resident')]
    [string]$Mode,
    [string]$Device = 'default',
    [string]$PcmPath,
    [string]$ReadyPath,
    [string]$ReceiptPath,
    [string]$EventName,
    [int]$MaxDurationMs = 30000
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
if ($env:OS -ne 'Windows_NT') { throw 'windows_audio_required' }
if ($Device -eq 'default') { $deviceSelection = 'default' }
elseif ($Device -match '^wavein:([0-9]{1,4})$') { $deviceSelection = $Device }
elseif ($Device -match '^wasapi:([A-Za-z0-9_.{}:-]{1,128})$') { $deviceSelection = $Device }
else { throw 'invalid_windows_input_device' }
if ($Mode -in @('capture', 'stop') -and [string]::IsNullOrWhiteSpace($EventName)) { throw 'capture_event_required' }
if ($Mode -eq 'capture' -and ([string]::IsNullOrWhiteSpace($PcmPath) -or [string]::IsNullOrWhiteSpace($ReadyPath) -or [string]::IsNullOrWhiteSpace($ReceiptPath) -or [string]::IsNullOrWhiteSpace([IO.Path]::GetDirectoryName($PcmPath)))) { throw 'capture_path_required' }
if ($MaxDurationMs -lt 100 -or $MaxDurationMs -gt 60000) { throw 'invalid_capture_duration' }

if (-not ('GameBuddyWaveIn.Native' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;

namespace GameBuddyWaveIn {
  [StructLayout(LayoutKind.Sequential)] public struct PROPERTYKEY { public Guid fmtid; public uint pid; }
  [StructLayout(LayoutKind.Explicit, Size=24)] public struct PROPVARIANT {
    [FieldOffset(0)] public ushort vt;
    [FieldOffset(8)] public IntPtr ptr;
    [FieldOffset(8)] public uint uintValue;
  }
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDeviceEnumerator {
    [PreserveSig] int EnumAudioEndpoints(int dataFlow, uint stateMask, out IMMDeviceCollection devices);
    [PreserveSig] int GetDefaultAudioEndpoint(int dataFlow, int role, out IMMDevice endpoint);
    [PreserveSig] int GetDevice([MarshalAs(UnmanagedType.LPWStr)] string id, out IMMDevice device);
    [PreserveSig] int RegisterEndpointNotificationCallback(IntPtr client);
    [PreserveSig] int UnregisterEndpointNotificationCallback(IntPtr client);
  }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDeviceCollection {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int Item(uint index, out IMMDevice device);
  }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMDevice {
    [PreserveSig] int Activate(ref Guid iid, uint clsCtx, IntPtr activationParams, [MarshalAs(UnmanagedType.IUnknown)] out object iface);
    [PreserveSig] int OpenPropertyStore(uint access, out IPropertyStore properties);
    [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id);
    [PreserveSig] int GetState(out uint state);
  }
  [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IPropertyStore {
    [PreserveSig] int GetCount(out uint count);
    [PreserveSig] int GetAt(uint index, out PROPERTYKEY key);
    [PreserveSig] int GetValue(ref PROPERTYKEY key, out PROPVARIANT value);
    [PreserveSig] int SetValue(ref PROPERTYKEY key, ref PROPVARIANT value);
    [PreserveSig] int Commit();
  }
  [ComImport, Guid("1BE09788-4B66-4609-8086-2A9A260C4E5A"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
  public interface IMMEndpoint {
    [PreserveSig] int GetDataFlow(out int dataFlow);
  }

  public sealed class ListedDevice {
    public uint Index;
    public string Name;
    public bool IsLoopback;
    public string EndpointDataFlow;
    public string EndpointFormFactor;
    public string EndpointId;
  }
  public sealed class EndpointSnapshot {
    public string Name;
    public string DataFlow;
    public string FormFactor;
    public string EndpointId;
    public bool IsLoopback;
  }

  public static class Native {
    [StructLayout(LayoutKind.Sequential)] public struct WAVEFORMATEX { public ushort wFormatTag,nChannels; public uint nSamplesPerSec,nAvgBytesPerSec; public ushort nBlockAlign,wBitsPerSample,cbSize; }
    [StructLayout(LayoutKind.Sequential)] public struct WAVEHDR { public IntPtr lpData; public uint dwBufferLength,dwBytesRecorded; public IntPtr dwUser; public uint dwFlags,dwLoops; public IntPtr lpNext,reserved; }
    [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Auto)] public struct WAVEINCAPS { public ushort wMid,wPid; public uint vDriverVersion; [MarshalAs(UnmanagedType.ByValTStr,SizeConst=32)] public string szPname; public uint dwFormats; public ushort wChannels,wReserved1; }
    [DllImport("winmm.dll")] public static extern uint waveInGetNumDevs();
    [DllImport("winmm.dll",CharSet=CharSet.Auto)] public static extern uint waveInGetDevCaps(IntPtr id,out WAVEINCAPS caps,uint size);
    [DllImport("winmm.dll")] public static extern uint waveInOpen(out IntPtr handle,int device,ref WAVEFORMATEX format,IntPtr callback,IntPtr instance,uint flags);
    [DllImport("winmm.dll")] public static extern uint waveInGetID(IntPtr handle,out uint deviceId);
    [DllImport("winmm.dll")] public static extern uint waveInPrepareHeader(IntPtr handle,ref WAVEHDR header,uint size);
    [DllImport("winmm.dll")] public static extern uint waveInAddBuffer(IntPtr handle,ref WAVEHDR header,uint size);
    [DllImport("winmm.dll")] public static extern uint waveInStart(IntPtr handle);
    [DllImport("winmm.dll")] public static extern uint waveInStop(IntPtr handle);
    [DllImport("winmm.dll")] public static extern uint waveInReset(IntPtr handle);
    [DllImport("winmm.dll")] public static extern uint waveInUnprepareHeader(IntPtr handle,ref WAVEHDR header,uint size);
    [DllImport("winmm.dll")] public static extern uint waveInClose(IntPtr handle);
    [DllImport("ole32.dll")] static extern int PropVariantClear(ref PROPVARIANT value);
    const uint WHDR_DONE=1;
    static readonly PROPERTYKEY PKEY_Device_FriendlyName = new PROPERTYKEY { fmtid = new Guid("A45C254E-DF1C-4EFD-8020-67D146A850E0"), pid = 14 };
    static readonly PROPERTYKEY PKEY_AudioEndpoint_FormFactor = new PROPERTYKEY { fmtid = new Guid("1DA5D803-D492-4EDD-8C23-E0C0FFEE7F0E"), pid = 0 };
    static WAVEFORMATEX Format(){return new WAVEFORMATEX{wFormatTag=1,nChannels=1,nSamplesPerSec=16000,nAvgBytesPerSec=32000,nBlockAlign=2,wBitsPerSample=16,cbSize=0};}
    static void Check(uint r,string op){if(r!=0)throw new InvalidOperationException(op+"_"+r);}
    static int DiagnosticDeviceIndex = -1;
    static string DiagnosticEndpointId = "", DiagnosticFormat = "16000Hz_1ch_16bit", DiagnosticDataFlow = "unknown", DiagnosticFormFactor = "unknown";
    static void ResetDiagnosticContext() { DiagnosticDeviceIndex = -1; DiagnosticEndpointId = ""; DiagnosticFormat = "16000Hz_1ch_16bit"; DiagnosticDataFlow = "unknown"; DiagnosticFormFactor = "unknown"; }
    static string SafeDiagnosticToken(string value, int maxLength) {
      if (string.IsNullOrEmpty(value)) return "";
      var b = new StringBuilder();
      for (int i = 0; i < value.Length && b.Length < maxLength; i++) {
        char c = value[i];
        b.Append(((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == '.' || c == '{' || c == '}' || c == ':' || c == '-') ? c : '_');
      }
      return b.ToString();
    }
    static void SetDiagnosticEndpoint(EndpointSnapshot endpoint) {
      if (endpoint == null) return;
      DiagnosticEndpointId = SafeDiagnosticToken(endpoint.EndpointId, 64);
      DiagnosticDataFlow = SafeDiagnosticToken(endpoint.DataFlow, 32);
      DiagnosticFormFactor = SafeDiagnosticToken(endpoint.FormFactor, 48);
    }
    static void BeginCaptureDiagnostics(int deviceIndex, string selection) {
      DiagnosticDeviceIndex = deviceIndex; DiagnosticFormat = "16000Hz_1ch_16bit";
      DiagnosticEndpointId = selection != null && selection.StartsWith("wasapi:", StringComparison.Ordinal) ? SafeDiagnosticToken(selection.Substring(7), 64) : "";
      DiagnosticDataFlow = "unknown"; DiagnosticFormFactor = "unknown";
    }
    static string DiagnosticContextJson() {
      return ",\"deviceIndex\":" + DiagnosticDeviceIndex.ToString(System.Globalization.CultureInfo.InvariantCulture) + ",\"endpointId\":" + ResidentJson(DiagnosticEndpointId) + ",\"format\":" + ResidentJson(DiagnosticFormat) + ",\"dataFlow\":" + ResidentJson(DiagnosticDataFlow) + ",\"formFactor\":" + ResidentJson(DiagnosticFormFactor);
    }
    static string SafeReasonFromException(Exception error) {
      for (Exception cursor = error; cursor != null; cursor = cursor.InnerException) {
        string message = cursor.Message ?? "";
        if (message.Length > 0 && message.Length <= 80 && Regex.IsMatch(message, "^[A-Za-z0-9_:-]+$")) return message;
      }
      try {
        Match match = Regex.Match(error == null ? "" : (error.ToString() ?? ""), "(wavein_[a-z0-9_]+|resident_[a-z0-9_:-]+|endpoint_not_found|input_device_loopback_rejected|invalid_windows_input_device|windows_[a-z0-9_:-]+|exit_-?[0-9]+)");
        if (match.Success && match.Groups[1].Value.Length <= 80) return match.Groups[1].Value;
      } catch { }
      return "windows_capture_failed";
    }
    public static string FailureJson(Exception error) {
      return "{\"state\":\"failed\",\"reason\":" + ResidentJson(SafeReasonFromException(error)) + DiagnosticContextJson() + "}";
    }

    static string ReadStringProperty(IPropertyStore store, PROPERTYKEY key) {
      PROPERTYKEY local = key;
      PROPVARIANT value = new PROPVARIANT();
      if (store.GetValue(ref local, out value) != 0) return null;
      try {
        if ((value.vt == 31 || value.vt == 8) && value.ptr != IntPtr.Zero) return Marshal.PtrToStringUni(value.ptr);
        return null;
      } finally { if (value.vt != 0) PropVariantClear(ref value); }
    }

    static bool TryReadUIntProperty(IPropertyStore store, PROPERTYKEY key, out uint result) {
      result = 0;
      PROPERTYKEY local = key;
      PROPVARIANT value = new PROPVARIANT();
      if (store.GetValue(ref local, out value) != 0) return false;
      try {
        switch (value.vt) {
          case 3: case 19: case 21: case 22: case 23: result = value.uintValue; return true;
          case 2: case 18: result = (uint)(value.uintValue & 0xffff); return true;
          default: return false;
        }
      } finally { if (value.vt != 0) PropVariantClear(ref value); }
    }

    static string FormFactorName(uint value) {
      switch (value) {
        case 0: return "RemoteNetworkDevice";
        case 1: return "Speakers";
        case 2: return "LineLevel";
        case 3: return "Headphones";
        case 4: return "Microphone";
        case 5: return "Headset";
        case 6: return "Handset";
        case 7: return "UnknownDigitalPassthrough";
        case 8: return "SPDIF";
        case 9: return "DigitalAudioDisplayDevice";
        case 10: return "UnknownFormFactor";
        default: return "UnknownFormFactor_" + value;
      }
    }

    static string DataFlowName(int flow) {
      if (flow == 0) return "render";
      if (flow == 1) return "capture";
      return "unknown";
    }

    static bool NameLooksLikeLoopback(string value) {
      if (string.IsNullOrEmpty(value)) return false;
      string lower = value.ToLowerInvariant();
      string[] hints = new string[] {
        "stereo mix", "\u7acb\u4f53\u58f0\u6df7\u97f3", "what u hear", "what you hear",
        "wave out mix", "loopback", "virtual audio", "vb-audio", "cable output", "voicemeeter", "virtual cable"
      };
      for (int i = 0; i < hints.Length; i++) if (lower.Contains(hints[i])) return true;
      return false;
    }

    static bool IsLoopback(string dataFlow, string formFactor, string name, string waveName) {
      if (dataFlow == "render") return true;
      if (formFactor == "Speakers" || formFactor == "Headphones" || formFactor == "SPDIF" ||
          formFactor == "DigitalAudioDisplayDevice" || formFactor == "RemoteNetworkDevice" ||
          formFactor == "UnknownDigitalPassthrough") return true;
      if (NameLooksLikeLoopback(name) || NameLooksLikeLoopback(waveName)) return true;
      return false;
    }

    static IMMDeviceEnumerator CreateEnumerator() {
      Type type = Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E"));
      return (IMMDeviceEnumerator)Activator.CreateInstance(type);
    }

    static EndpointSnapshot ReadEndpoint(IMMDevice device, int flow) {
      string endpointId = "";
      try { device.GetId(out endpointId); } catch { }
      if (endpointId == null) endpointId = "";
      string name = "unknown";
      string formFactor = "UnknownFormFactor";
      IPropertyStore properties = null;
      try {
        if (device.OpenPropertyStore(0, out properties) == 0 && properties != null) {
          string friendly = ReadStringProperty(properties, PKEY_Device_FriendlyName);
          if (!string.IsNullOrEmpty(friendly)) name = friendly.Trim();
          uint value;
          if (TryReadUIntProperty(properties, PKEY_AudioEndpoint_FormFactor, out value)) formFactor = FormFactorName(value);
        }
      } finally { if (properties != null) { try { Marshal.ReleaseComObject(properties); } catch { } } }
      int actualFlow = flow;
      try {
        IMMEndpoint endpoint = device as IMMEndpoint;
        if (endpoint != null) {
          int reported;
          if (endpoint.GetDataFlow(out reported) == 0) actualFlow = reported;
        }
      } catch { }
      EndpointSnapshot snapshot = new EndpointSnapshot();
      snapshot.EndpointId = endpointId;
      snapshot.Name = name;
      snapshot.DataFlow = DataFlowName(actualFlow);
      snapshot.FormFactor = formFactor;
      snapshot.IsLoopback = IsLoopback(snapshot.DataFlow, formFactor, name, "");
      return snapshot;
    }

    static List<EndpointSnapshot> ReadEndpoints() {
      List<EndpointSnapshot> result = new List<EndpointSnapshot>();
      IMMDeviceEnumerator enumerator = null;
      try {
        enumerator = CreateEnumerator();
        if (enumerator == null) return result;
        for (int flow = 0; flow <= 1; flow++) {
          IMMDeviceCollection collection = null;
          if (enumerator.EnumAudioEndpoints(flow, 1, out collection) != 0 || collection == null) continue;
          try {
            uint count = 0;
            if (collection.GetCount(out count) != 0) continue;
            for (uint i = 0; i < count; i++) {
              IMMDevice device = null;
              if (collection.Item(i, out device) != 0 || device == null) continue;
              try {
                EndpointSnapshot snapshot = ReadEndpoint(device, flow);
                if (snapshot != null) result.Add(snapshot);
              } finally { Marshal.ReleaseComObject(device); }
            }
          } finally { Marshal.ReleaseComObject(collection); }
        }
      } catch { }
      finally { if (enumerator != null) { try { Marshal.ReleaseComObject(enumerator); } catch { } } }
      return result;
    }

    static EndpointSnapshot ReadDefaultCaptureEndpoint() {
      IMMDeviceEnumerator enumerator = null;
      IMMDevice device = null;
      try {
        enumerator = CreateEnumerator();
        if (enumerator == null) return null;
        if (enumerator.GetDefaultAudioEndpoint(1, 0, out device) != 0 || device == null) return null;
        return ReadEndpoint(device, 1);
      } catch { return null; }
      finally {
        if (device != null) { try { Marshal.ReleaseComObject(device); } catch { } }
        if (enumerator != null) { try { Marshal.ReleaseComObject(enumerator); } catch { } }
      }
    }

    static EndpointSnapshot UnknownEndpoint(string waveName) {
      EndpointSnapshot snapshot = new EndpointSnapshot();
      snapshot.Name = waveName ?? "";
      snapshot.DataFlow = "unknown";
      snapshot.FormFactor = "unknown";
      snapshot.EndpointId = "";
      snapshot.IsLoopback = IsLoopback(snapshot.DataFlow, snapshot.FormFactor, snapshot.Name, snapshot.Name);
      return snapshot;
    }

    static EndpointSnapshot MatchEndpoint(List<EndpointSnapshot> endpoints, string waveName) {
      string trimmed = (waveName ?? "").Trim();
      EndpointSnapshot exact = null;
      EndpointSnapshot partial = null;
      for (int i = 0; i < endpoints.Count; i++) {
        EndpointSnapshot ep = endpoints[i];
        string endpointName = (ep.Name ?? "").Trim();
        if (endpointName.Length > 0 && trimmed.Length > 0 && string.Equals(endpointName, trimmed, StringComparison.OrdinalIgnoreCase)) {
          if (ep.DataFlow == "capture") { exact = ep; break; }
          if (exact == null) exact = ep;
        } else if (partial == null && endpointName.Length > 0 && trimmed.Length > 0 &&
                   (endpointName.IndexOf(trimmed, StringComparison.OrdinalIgnoreCase) >= 0 ||
                    trimmed.IndexOf(endpointName, StringComparison.OrdinalIgnoreCase) >= 0)) {
          partial = ep;
        }
      }
      EndpointSnapshot matched = exact != null ? exact : partial;
      if (matched == null) return UnknownEndpoint(trimmed);
      EndpointSnapshot result = new EndpointSnapshot();
      result.Name = matched.Name;
      result.DataFlow = matched.DataFlow;
      result.FormFactor = matched.FormFactor;
      result.EndpointId = matched.EndpointId;
      result.IsLoopback = IsLoopback(matched.DataFlow, matched.FormFactor, matched.Name, trimmed);
      return result;
    }

    static EndpointSnapshot ResolveEndpoint(List<EndpointSnapshot> endpoints, int waveIndex, bool defaultSelection, string waveName) {
      if (defaultSelection) {
        EndpointSnapshot preferred = ReadDefaultCaptureEndpoint();
        if (preferred != null) {
          preferred.IsLoopback = IsLoopback(preferred.DataFlow, preferred.FormFactor, preferred.Name, waveName ?? "");
          return preferred;
        }
      }
      return MatchEndpoint(endpoints, waveName);
    }

    static EndpointSnapshot ResolveSingleEndpoint(bool defaultSelection, string waveName) {
      List<EndpointSnapshot> endpoints = ReadEndpoints();
      return ResolveEndpoint(endpoints, -1, defaultSelection, waveName);
    }

    static bool IsValidEndpointId(string value) {
      if (string.IsNullOrEmpty(value) || value.Length > 128) return false;
      for (int i = 0; i < value.Length; i++) {
        char c = value[i];
        bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
          c == '_' || c == '.' || c == '{' || c == '}' || c == ':' || c == '-';
        if (!ok) return false;
      }
      return true;
    }

    public static int ResolveSelection(string selection) {
      ResetDiagnosticContext();
      if (string.IsNullOrEmpty(selection) || selection == "default") return -1;
      if (selection.StartsWith("wavein:", StringComparison.Ordinal)) {
        int index;
        if (!Int32.TryParse(selection.Substring(7), out index) || index < 0 || index > 9999) {
          DiagnosticEndpointId = SafeDiagnosticToken(selection, 64);
          throw new InvalidOperationException("invalid_windows_input_device");
        }
        DiagnosticDeviceIndex = index;
        return index;
      }
      if (!selection.StartsWith("wasapi:", StringComparison.Ordinal)) {
        DiagnosticEndpointId = SafeDiagnosticToken(selection, 64);
        throw new InvalidOperationException("invalid_windows_input_device");
      }
      string endpointId = selection.Substring(7);
      DiagnosticEndpointId = SafeDiagnosticToken(endpointId, 64);
      if (!IsValidEndpointId(endpointId)) throw new InvalidOperationException("invalid_windows_input_device");
      List<EndpointSnapshot> endpoints = ReadEndpoints();
      EndpointSnapshot selected = null;
      for (int i = 0; i < endpoints.Count; i++) {
        if (string.Equals(endpoints[i].EndpointId, endpointId, StringComparison.OrdinalIgnoreCase)) {
          selected = endpoints[i];
          break;
        }
      }
      if (selected == null) throw new InvalidOperationException("endpoint_not_found");
      SetDiagnosticEndpoint(selected);
      if (selected.DataFlow != "capture" || selected.IsLoopback)
        throw new InvalidOperationException("input_device_loopback_rejected");
      uint count = waveInGetNumDevs();
      for (uint i = 0; i < count; i++) {
        WAVEINCAPS c;
        if (waveInGetDevCaps((IntPtr)i, out c, (uint)Marshal.SizeOf(typeof(WAVEINCAPS))) != 0) continue;
        string waveName = c.szPname ?? "unknown";
        EndpointSnapshot ep = ResolveEndpoint(endpoints, (int)i, false, waveName);
        if (ep != null && string.Equals(ep.EndpointId, endpointId, StringComparison.OrdinalIgnoreCase)) {
          DiagnosticDeviceIndex = (int)i;
          SetDiagnosticEndpoint(ep);
          if (ep.IsLoopback) throw new InvalidOperationException("input_device_loopback_rejected");
          return (int)i;
        }
      }
      throw new InvalidOperationException("endpoint_not_found");
    }

    static EndpointSnapshot ResolveSelectedEndpoint(string selection, bool defaultSelection, string waveName) {
      if (selection != null && selection.StartsWith("wasapi:", StringComparison.Ordinal)) {
        string endpointId = selection.Substring(7);
        DiagnosticEndpointId = SafeDiagnosticToken(endpointId, 64);
        List<EndpointSnapshot> endpoints = ReadEndpoints();
        for (int i = 0; i < endpoints.Count; i++) {
          EndpointSnapshot ep = endpoints[i];
          if (!string.Equals(ep.EndpointId, endpointId, StringComparison.OrdinalIgnoreCase)) continue;
          SetDiagnosticEndpoint(ep);
          if (ep.DataFlow != "capture" || ep.IsLoopback) throw new InvalidOperationException("input_device_loopback_rejected");
          EndpointSnapshot result = new EndpointSnapshot();
          result.Name = ep.Name;
          result.DataFlow = ep.DataFlow;
          result.FormFactor = ep.FormFactor;
          result.EndpointId = ep.EndpointId;
          result.IsLoopback = IsLoopback(ep.DataFlow, ep.FormFactor, ep.Name, waveName ?? "");
          return result;
        }
        throw new InvalidOperationException("endpoint_not_found");
      }
      return ResolveSingleEndpoint(defaultSelection, waveName);
    }

    public static ListedDevice[] List(){
      uint count=waveInGetNumDevs();
      ListedDevice[] values=new ListedDevice[count];
      List<EndpointSnapshot> endpoints = ReadEndpoints();
      for(uint i=0;i<count;i++){
        WAVEINCAPS c;
        DiagnosticDeviceIndex = (int)i;
        DiagnosticEndpointId = "";
        DiagnosticFormat = "16000Hz_1ch_16bit";
        DiagnosticDataFlow = "unknown";
        DiagnosticFormFactor = "unknown";
        Check(waveInGetDevCaps((IntPtr)i,out c,(uint)Marshal.SizeOf(typeof(WAVEINCAPS))),"wavein_get_caps");
        string name = c.szPname ?? "unknown";
        EndpointSnapshot ep = ResolveEndpoint(endpoints, (int)i, false, name);
        SetDiagnosticEndpoint(ep);
        ListedDevice device = new ListedDevice();
        device.Index = i;
        device.Name = name;
        device.IsLoopback = ep.IsLoopback;
        device.EndpointDataFlow = ep.DataFlow;
        device.EndpointFormFactor = ep.FormFactor;
        device.EndpointId = ep.EndpointId;
        values[i] = device;
      }
      return values;
    }

    public static CaptureResult Capture(int device,string selection,string eventName,string readyPath,int milliseconds){
      BeginCaptureDiagnostics(device, selection);
      var bytes=new byte[Math.Min(960000,Math.Max(3200,(milliseconds*32)+3200))]; IntPtr handle=IntPtr.Zero;GCHandle pin=default(GCHandle);WAVEHDR header=new WAVEHDR();bool prepared=false;
      try {var f=Format();Check(waveInOpen(out handle,device,ref f,IntPtr.Zero,IntPtr.Zero,0),"wavein_open");uint actualDevice;Check(waveInGetID(handle,out actualDevice),"wavein_get_id");WAVEINCAPS caps;Check(waveInGetDevCaps((IntPtr)actualDevice,out caps,(uint)Marshal.SizeOf(typeof(WAVEINCAPS))),"wavein_get_caps");pin=GCHandle.Alloc(bytes,GCHandleType.Pinned);header.lpData=pin.AddrOfPinnedObject();header.dwBufferLength=(uint)bytes.Length;Check(waveInPrepareHeader(handle,ref header,(uint)Marshal.SizeOf(typeof(WAVEHDR))),"wavein_prepare");prepared=true;Check(waveInAddBuffer(handle,ref header,(uint)Marshal.SizeOf(typeof(WAVEHDR))),"wavein_add_buffer");Check(waveInStart(handle),"wavein_start");
        File.WriteAllText(readyPath,"ready");
        using(var stop=new EventWaitHandle(false,EventResetMode.ManualReset,eventName)){ var deadline=DateTime.UtcNow.AddMilliseconds(milliseconds);while((header.dwFlags&WHDR_DONE)==0&&DateTime.UtcNow<deadline&&!stop.WaitOne(10)){} }
        Check(waveInStop(handle),"wavein_stop"); var count=(int)header.dwBytesRecorded;Check(waveInReset(handle),"wavein_reset");if(count<=0||count>bytes.Length||count%2!=0)throw new InvalidOperationException("wavein_no_pcm16");var output=new byte[count];Buffer.BlockCopy(bytes,0,output,0,count);
        string deviceName = caps.szPname ?? "unknown";
        EndpointSnapshot endpoint = ResolveSelectedEndpoint(selection, device == -1 || actualDevice == 4294967295, deviceName);
        SetDiagnosticEndpoint(endpoint);
        return new CaptureResult{Bytes=output,DeviceId=actualDevice,DeviceName=deviceName,IsLoopback=endpoint.IsLoopback,EndpointDataFlow=endpoint.DataFlow,EndpointFormFactor=endpoint.FormFactor,EndpointId=endpoint.EndpointId};
      } finally {if(handle!=IntPtr.Zero){waveInReset(handle);if(prepared)waveInUnprepareHeader(handle,ref header,(uint)Marshal.SizeOf(typeof(WAVEHDR)));waveInClose(handle);}if(pin.IsAllocated)pin.Free();}
    }
    public sealed class CaptureResult { public byte[] Bytes; public uint DeviceId; public string DeviceName; public bool IsLoopback; public string EndpointDataFlow; public string EndpointFormFactor; public string EndpointId; }
    public static void Stop(string eventName){using(var stop=new EventWaitHandle(false,EventResetMode.ManualReset,eventName)){stop.Set();}}

    static readonly object ResidentGate = new object();
    static readonly Queue<string> ResidentCommands = new Queue<string>();
    static readonly AutoResetEvent ResidentCaptureSignal = new AutoResetEvent(false);
    static string ResidentActiveRequestId = null;
    static int ResidentStopKind = 0;
    static string ResidentPendingStopRequestId = null;
    static int ResidentPendingStopKind = 0;
    static int ResidentDeviceId = -1;
    static bool ResidentInputClosed = false;
    static string ResidentDeviceSelection = "default";
    static StreamWriter ResidentWriter = null;

    static string ResidentJson(string value) {
      if (value == null) return "\"\"";
      StringBuilder builder = new StringBuilder("\"");
      for (int i = 0; i < value.Length; i++) {
        char c = value[i];
        if (c == '\\') builder.Append("\\\\");
        else if (c == '\"') builder.Append("\\\"");
        else if (c == '\r') builder.Append("\\r");
        else if (c == '\n') builder.Append("\\n");
        else if (c == '\t') builder.Append("\\t");
        else if (c < 0x20) builder.Append("\\u" + ((int)c).ToString("x4"));
        else builder.Append(c);
      }
      builder.Append("\"");
      return builder.ToString();
    }

    static void ResidentLine(string line) {
      lock (ResidentGate) { if (ResidentWriter != null) { ResidentWriter.WriteLine(line); ResidentWriter.Flush(); } }
    }

    static string ResidentSafeReason(Exception error) {
      string message = error == null || error.Message == null ? "" : error.Message;
      if (message.Length == 0 || message.Length > 80) return "resident_capture_failed";
      for (int i = 0; i < message.Length; i++) {
        char c = message[i];
        bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') || c == '_' || c == ':' || c == '-';
        if (!ok) return "resident_capture_failed";
      }
      return message;
    }

    static string ResidentDecodePath(string value) {
      return Encoding.UTF8.GetString(Convert.FromBase64String(value));
    }

    static void ResidentReadLoop(Stream input) {
      StreamReader reader = null;
      try {
        reader = new StreamReader(input, new UTF8Encoding(false), false, 4096);
        string line;
        while ((line = reader.ReadLine()) != null) {
          if (line.StartsWith("stop|", StringComparison.Ordinal) || line.StartsWith("cancel|", StringComparison.Ordinal)) {
            string requestId = line.Substring(line.IndexOf('|') + 1);
            lock (ResidentGate) {
              if (ResidentActiveRequestId != null && ResidentActiveRequestId == requestId) {
                ResidentStopKind = line.StartsWith("stop|", StringComparison.Ordinal) ? 1 : 2;
                ResidentCaptureSignal.Set();
              } else if (ResidentActiveRequestId == null) {
                ResidentPendingStopRequestId = requestId;
                ResidentPendingStopKind = line.StartsWith("stop|", StringComparison.Ordinal) ? 1 : 2;
              }
            }
          } else {
            lock (ResidentGate) {
              ResidentCommands.Enqueue(line);
              Monitor.PulseAll(ResidentGate);
            }
          }
        }
      } catch { }
      finally {
        try { if (reader != null) reader.Dispose(); } catch { }
        lock (ResidentGate) {
          ResidentInputClosed = true;
          Monitor.PulseAll(ResidentGate);
          if (ResidentActiveRequestId != null) { ResidentStopKind = 2; ResidentCaptureSignal.Set(); }
        }
      }
    }

    static void ResidentHandleCapture(string line) {
      ResetDiagnosticContext();
      string[] parts = line.Split('|');
      string requestId = null;
      try {
        if (parts.Length != 6) throw new InvalidOperationException("resident_protocol_invalid");
        requestId = parts[1];
        if (requestId.Length == 0 || requestId.Length > 128) throw new InvalidOperationException("resident_request_invalid");
        string pcmPath = ResidentDecodePath(parts[2]);
        string readyPath = ResidentDecodePath(parts[3]);
        string receiptPath = ResidentDecodePath(parts[4]);
        int maxMs;
        if (!Int32.TryParse(parts[5], out maxMs) || maxMs < 100 || maxMs > 60000) throw new InvalidOperationException("invalid_capture_duration");
        lock (ResidentGate) {
          ResidentActiveRequestId = requestId;
          ResidentStopKind = 0;
          ResidentCaptureSignal.Reset();
          if (ResidentPendingStopRequestId == requestId) {
            ResidentStopKind = ResidentPendingStopKind;
            ResidentPendingStopRequestId = null;
            ResidentPendingStopKind = 0;
            ResidentCaptureSignal.Set();
          } else {
            ResidentPendingStopRequestId = null;
            ResidentPendingStopKind = 0;
          }
        }
        ResidentCapture(requestId, pcmPath, readyPath, receiptPath, maxMs);
      } catch (Exception error) {
        string reason = ResidentSafeReason(error);
        string context = DiagnosticContextJson();
        if (requestId == null) ResidentLine("{\"state\":\"failed\",\"reason\":" + ResidentJson(reason) + context + "}");
        else ResidentLine("{\"state\":\"failed\",\"requestId\":" + ResidentJson(requestId) + ",\"reason\":" + ResidentJson(reason) + context + "}");
      } finally {
        lock (ResidentGate) { ResidentActiveRequestId = null; ResidentStopKind = 0; }
      }
    }

    static void ResidentCapture(string requestId, string pcmPath, string readyPath, string receiptPath, int milliseconds) {
      BeginCaptureDiagnostics(ResidentDeviceId, ResidentDeviceSelection);
      byte[] bytes = new byte[Math.Min(960000, Math.Max(3200, (milliseconds * 32) + 3200))];
      IntPtr handle = IntPtr.Zero;
      GCHandle pin = default(GCHandle);
      WAVEHDR header = new WAVEHDR();
      bool prepared = false;
      try {
        WAVEFORMATEX format = Format();
        Check(waveInOpen(out handle, ResidentDeviceId, ref format, IntPtr.Zero, IntPtr.Zero, 0), "wavein_open");
        uint actualDevice;
        Check(waveInGetID(handle, out actualDevice), "wavein_get_id");
        WAVEINCAPS caps;
        Check(waveInGetDevCaps((IntPtr)actualDevice, out caps, (uint)Marshal.SizeOf(typeof(WAVEINCAPS))), "wavein_get_caps");
        pin = GCHandle.Alloc(bytes, GCHandleType.Pinned);
        header.lpData = pin.AddrOfPinnedObject();
        header.dwBufferLength = (uint)bytes.Length;
        Check(waveInPrepareHeader(handle, ref header, (uint)Marshal.SizeOf(typeof(WAVEHDR))), "wavein_prepare");
        prepared = true;
        Check(waveInAddBuffer(handle, ref header, (uint)Marshal.SizeOf(typeof(WAVEHDR))), "wavein_add_buffer");
        Check(waveInStart(handle), "wavein_start");
        File.WriteAllText(readyPath, "ready");
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(milliseconds);
        int kind = 0;
        for (;;) {
          lock (ResidentGate) { kind = ResidentStopKind; }
          if (kind != 0) break;
          if ((header.dwFlags & 1) != 0) break;
          if (DateTime.UtcNow >= deadline) break;
          ResidentCaptureSignal.WaitOne(2);
        }
        Check(waveInStop(handle), "wavein_stop");
        int count = (int)header.dwBytesRecorded;
        Check(waveInReset(handle), "wavein_reset");
        if (kind == 2) {
          ResidentLine("{\"state\":\"cancelled\",\"requestId\":" + ResidentJson(requestId) + "}");
          return;
        }
        if (count <= 0 || count > bytes.Length || count % 2 != 0) throw new InvalidOperationException("wavein_no_pcm16");
        byte[] output = new byte[count];
        Buffer.BlockCopy(bytes, 0, output, 0, count);
        string deviceName = caps.szPname ?? "unknown";
        EndpointSnapshot endpoint = ResolveSelectedEndpoint(ResidentDeviceSelection, ResidentDeviceId == -1 || actualDevice == 4294967295u, deviceName);
        SetDiagnosticEndpoint(endpoint);
        string resolvedId = actualDevice == 4294967295u ? "wavein:default" : "wavein:" + actualDevice;
        string deviceSelection = ResidentDeviceSelection;
        string receipt = "{\"state\":\"passed\",\"mode\":\"capture\",\"device\":" + ResidentJson(deviceSelection) + ",\"resolvedDeviceId\":" + ResidentJson(resolvedId) + ",\"resolvedDeviceName\":" + ResidentJson(deviceName) + ",\"pcm16Bytes\":" + output.Length + ",\"isLoopback\":" + (endpoint.IsLoopback ? "true" : "false") + ",\"endpointDataFlow\":" + ResidentJson(endpoint.DataFlow) + ",\"endpointFormFactor\":" + ResidentJson(endpoint.FormFactor) + ",\"endpointId\":" + ResidentJson(endpoint.EndpointId) + "}";
        File.WriteAllBytes(pcmPath, output);
        File.WriteAllText(receiptPath, receipt, new UTF8Encoding(false));
        ResidentLine("{\"state\":\"passed\",\"mode\":\"resident\",\"requestId\":" + ResidentJson(requestId) + ",\"device\":" + ResidentJson(deviceSelection) + ",\"resolvedDeviceId\":" + ResidentJson(resolvedId) + ",\"resolvedDeviceName\":" + ResidentJson(deviceName) + ",\"pcm16Bytes\":" + output.Length + ",\"isLoopback\":" + (endpoint.IsLoopback ? "true" : "false") + ",\"endpointDataFlow\":" + ResidentJson(endpoint.DataFlow) + ",\"endpointFormFactor\":" + ResidentJson(endpoint.FormFactor) + ",\"endpointId\":" + ResidentJson(endpoint.EndpointId) + "}");
      } finally {
        if (handle != IntPtr.Zero) {
          try { waveInStop(handle); } catch { }
          try { waveInReset(handle); } catch { }
          if (prepared) { try { waveInUnprepareHeader(handle, ref header, (uint)Marshal.SizeOf(typeof(WAVEHDR))); } catch { } }
          try { waveInClose(handle); } catch { }
        }
        if (pin.IsAllocated) pin.Free();
      }
    }

    public static void Resident(string selection, Stream input, Stream output) {
      int device;
      try { device = ResolveSelection(selection); }
      catch (Exception error) {
        string reason = ResidentSafeReason(error);
        try {
          using (StreamWriter writer = new StreamWriter(output, new UTF8Encoding(false))) {
            writer.AutoFlush = true;
            writer.WriteLine("{\"state\":\"failed\",\"reason\":" + ResidentJson(reason) + DiagnosticContextJson() + "}");
          }
        } catch { }
        throw;
      }
      lock (ResidentGate) {
        ResidentCommands.Clear();
        ResidentActiveRequestId = null;
        ResidentStopKind = 0;
        ResidentPendingStopRequestId = null;
        ResidentPendingStopKind = 0;
        ResidentDeviceId = device;
        ResidentDeviceSelection = selection;
        ResidentInputClosed = false;
        ResidentWriter = new StreamWriter(output, new UTF8Encoding(false));
        ResidentWriter.AutoFlush = true;
      }
      Thread reader = new Thread(() => ResidentReadLoop(input));
      reader.IsBackground = true;
      reader.Start();
      ResidentLine("{\"state\":\"resident_ready\",\"mode\":\"resident\"}");
      for (;;) {
        string line = null;
        lock (ResidentGate) {
          while (ResidentCommands.Count == 0 && !ResidentInputClosed) Monitor.Wait(ResidentGate);
          if (ResidentCommands.Count == 0 && ResidentInputClosed) break;
          line = ResidentCommands.Dequeue();
        }
        if (line == "shutdown") break;
        if (line.StartsWith("capture|", StringComparison.Ordinal)) { ResidentHandleCapture(line); continue; }
        ResidentLine("{\"state\":\"failed\",\"reason\":\"resident_unknown_command\"}");
      }
      ResidentLine("{\"state\":\"resident_closed\",\"mode\":\"resident\"}");
      lock (ResidentGate) { try { ResidentWriter.Flush(); } catch { } ResidentWriter = null; }
    }
  }
}
'@
}
function Write-GameBuddyFailure($ErrorRecord) {
  $exception = $null
  if ($ErrorRecord -is [System.Management.Automation.ErrorRecord]) { $exception = $ErrorRecord.Exception }
  elseif ($ErrorRecord -is [System.Exception]) { $exception = $ErrorRecord }
  try {
    if ('GameBuddyWaveIn.Native' -as [type]) {
      [Console]::Error.WriteLine([GameBuddyWaveIn.Native]::FailureJson($exception))
      return
    }
  } catch { }
  [Console]::Error.WriteLine('{"state":"failed","reason":"windows_capture_failed"}')
}
if ($Mode -eq 'resident') {
  $stdin = [Console]::OpenStandardInput()
  $stdout = [Console]::OpenStandardOutput()
  try { [GameBuddyWaveIn.Native]::Resident($deviceSelection, $stdin, $stdout); exit 0 }
  catch { Write-GameBuddyFailure $_; exit 3 }
}
if ($Mode -eq 'list') {
  try {
    [GameBuddyWaveIn.Native]::List() | ForEach-Object {
      $listId = if ($_.EndpointId -match '^[A-Za-z0-9_.{}:-]{1,128}$') { 'wasapi:' + $_.EndpointId } else { 'wavein:' + $_.Index }
      [pscustomobject]@{
        id = $listId
        name = $_.Name
        isLoopback = $_.IsLoopback
        endpointDataFlow = $_.EndpointDataFlow
        endpointFormFactor = $_.EndpointFormFactor
        endpointId = $_.EndpointId
      }
    } | ConvertTo-Json -Compress
  } catch { Write-GameBuddyFailure $_; exit 1 }
  exit 0
}
if ($Mode -eq 'stop') {
  try { [GameBuddyWaveIn.Native]::Stop($EventName); [pscustomobject]@{state='stopped'}|ConvertTo-Json -Compress }
  catch { Write-GameBuddyFailure $_; exit 1 }
  exit 0
}
try {
  $deviceId = [GameBuddyWaveIn.Native]::ResolveSelection($deviceSelection)
  $event = if ($Mode -eq 'probe') { "GameBuddyWaveInProbe_$([Guid]::NewGuid().ToString('N'))" } else { $EventName }
  $duration = if ($Mode -eq 'probe') { 250 } else { $MaxDurationMs }
  $ready = if ($Mode -eq 'capture') { $ReadyPath } else { [IO.Path]::GetTempFileName() }
  try { $capture=[GameBuddyWaveIn.Native]::Capture($deviceId,$deviceSelection,$event,$ready,$duration) }
  finally { if ($Mode -eq 'probe') { Remove-Item -LiteralPath $ready -Force -ErrorAction SilentlyContinue } }
  $receiptDeviceId = if ($capture.DeviceId -eq 4294967295) { 'wavein:default' } else { "wavein:"+$capture.DeviceId }
  $receipt=[pscustomobject]@{
    state='passed'
    mode=$Mode
    device=$Device
    resolvedDeviceId=$receiptDeviceId
    resolvedDeviceName=$capture.DeviceName
    pcm16Bytes=$capture.Bytes.Length
    isLoopback=$capture.IsLoopback
    endpointDataFlow=$capture.EndpointDataFlow
    endpointFormFactor=$capture.EndpointFormFactor
    endpointId=$capture.EndpointId
  }
  if ($Mode -eq 'capture') { [IO.File]::WriteAllBytes($PcmPath,$capture.Bytes); [IO.File]::WriteAllText($ReceiptPath,($receipt|ConvertTo-Json -Compress),[Text.UTF8Encoding]::new($false)) }
  $receipt|ConvertTo-Json -Compress
} catch {
  Write-GameBuddyFailure $_
  exit 1
}
