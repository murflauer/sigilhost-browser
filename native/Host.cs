using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Management;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Microsoft.Win32;

internal static class Host
{
    private const string AppVersion = "1.0.3";
    private const string HwidValue = "sigilhostbrowser";
    private const int DefaultPingBudgetMs = 10000;
    private const int MaxPingBudgetMs = 30000;
    private const int MaxPingTimeoutMs = 15000;
    private const int MaxHostMessageBytes = 900 * 1024;
    private const int MaxFetchBytes = 512 * 1024;
    private const int MaxAssetDownloadBytes = 64 * 1024 * 1024;
    private const int MaxAssetUnpackedBytes = 64 * 1024 * 1024;
    private const long MaxUpdateUnpackedBytes = 512L * 1024 * 1024;
    private const int MaxUpdateEntries = 5000;
    private const string DefaultPingUrl = "https://www.gstatic.com/generate_204";

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr CreateJobObject(IntPtr lpJobAttributes, string lpName);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr hJob, int infoClass, IntPtr lpJobObjectInfo, uint cbJobObjectInfoLength);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr hJob, IntPtr hProcess);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr hObject);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool DeleteFileW(string lpFileName);

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_BASIC_LIMIT_INFORMATION
    {
        public long PerProcessUserTimeLimit;
        public long PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize;
        public UIntPtr MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass;
        public uint SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct IO_COUNTERS
    {
        public ulong ReadOperationCount;
        public ulong WriteOperationCount;
        public ulong OtherOperationCount;
        public ulong ReadTransferCount;
        public ulong WriteTransferCount;
        public ulong OtherTransferCount;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct JOBOBJECT_EXTENDED_LIMIT_INFORMATION
    {
        public JOBOBJECT_BASIC_LIMIT_INFORMATION BasicLimitInformation;
        public IO_COUNTERS IoInfo;
        public UIntPtr ProcessMemoryLimit;
        public UIntPtr JobMemoryLimit;
        public UIntPtr PeakProcessMemoryUsed;
        public UIntPtr PeakJobMemoryUsed;
    }

    private static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    private static readonly string DataDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "SigilHostBrowser");
    private static readonly string XrayDir = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", "xray"));
    private static readonly string XrayExe = Path.Combine(XrayDir, "xray.exe");
    private static readonly string CoreVersionPath = Path.Combine(XrayDir, "version.txt");
    private static readonly string GeoipPath = Path.Combine(XrayDir, "geoip.dat");
    private static readonly string GeositePath = Path.Combine(XrayDir, "geosite.dat");
    private static readonly string ConfigPath = Path.Combine(DataDir, "config.json");
    private static readonly string LogPath = Path.Combine(DataDir, "xray-error.log");
    private static readonly string PidPath = Path.Combine(DataDir, "xray.pid");
    private static readonly string PingPidPath = Path.Combine(DataDir, "ping.pid");
    private static readonly string HwidPath = Path.Combine(DataDir, "hwid.txt");

    private static int Main()
    {
        try
        {
            ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072;
            Directory.CreateDirectory(DataDir);
            // Файлы из скачанного архива помечаются Windows как «из интернета», и тогда
            // ShellExecute показывает предупреждение безопасности при каждом запуске xray.exe.
            StripMarkOfTheWeb(XrayExe);
            StripMarkOfTheWeb(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "SigilHostXrayHost.exe"));
            Dictionary<string, object> message = ReadMessage();
            if (message == null) return 0;
            Dictionary<string, object> response;
            try
            {
                response = Handle(message);
            }
            catch (Exception ex)
            {
                response = Error("exception", ex.Message);
            }
            WriteMessage(response);
        }
        catch (InvalidDataException ex)
        {
            try { WriteMessage(Error("message_too_large", ex.Message)); } catch { }
        }
        catch (Exception ex)
        {
            try { WriteMessage(Error("fatal", ex.Message)); } catch { }
        }
        return 0;
    }

    private static void StripMarkOfTheWeb(string path)
    {
        try
        {
            if (!string.IsNullOrEmpty(path) && File.Exists(path)) DeleteFileW(path + ":Zone.Identifier");
        }
        catch
        {
            // метки могло не быть или файл занят — запуск всё равно продолжится
        }
    }

    private static Dictionary<string, object> Handle(Dictionary<string, object> message)
    {
        string cmd = message.ContainsKey("cmd") ? Convert.ToString(message["cmd"]) : "";
        switch (cmd)
        {
            case "status": return Status();
            case "fetch": return Fetch(message);
            case "assets": return SyncAssets(message);
            case "start": return Start(message);
            case "stop":
            {
                Mutex stopLock = AcquireXrayLock(8000);
                if (stopLock == null) return Error("xray_busy", "Помощник занят другой операцией. Повторите попытку.");
                try
                {
                    StopInternal();
                }
                finally
                {
                    ReleaseXrayLock(stopLock);
                }
                return Ok(null);
            }
            case "ping": return PingTargets(message);
            case "update": return UpdateClient(message);
            default: return Error("unknown_cmd", "Неизвестная команда: " + cmd);
        }
    }

    private static Dictionary<string, object> Ok(Dictionary<string, object> extra)
    {
        var result = new Dictionary<string, object>();
        result["ok"] = true;
        if (extra != null)
        {
            foreach (KeyValuePair<string, object> pair in extra) result[pair.Key] = pair.Value;
        }
        return result;
    }

    private static Dictionary<string, object> Error(string message)
    {
        return Error("", message);
    }

    private static Dictionary<string, object> Error(string code, string message)
    {
        var result = new Dictionary<string, object>();
        result["ok"] = false;
        result["error"] = message ?? "";
        if (!string.IsNullOrEmpty(code)) result["code"] = code;
        return result;
    }

    private static Dictionary<string, object> ReadMessage()
    {
        Stream stdin = Console.OpenStandardInput();
        byte[] lengthBytes = ReadExact(stdin, 4);
        if (lengthBytes == null) return null;
        int length = BitConverter.ToInt32(lengthBytes, 0);
        if (length <= 0 || length > 64 * 1024 * 1024)
        {
            throw new InvalidDataException("Недопустимый размер входящего сообщения.");
        }
        byte[] body = ReadExact(stdin, length);
        if (body == null)
        {
            throw new InvalidDataException("Входящее сообщение пришло не полностью.");
        }
        return Json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(body));
    }

    private static byte[] ReadExact(Stream stream, int count)
    {
        byte[] buffer = new byte[count];
        int offset = 0;
        while (offset < count)
        {
            int read = stream.Read(buffer, offset, count - offset);
            if (read <= 0) return null;
            offset += read;
        }
        return buffer;
    }

    private static void WriteMessage(object payload)
    {
        byte[] bytes = Encoding.UTF8.GetBytes(Json.Serialize(payload));
        // Chrome принимает от Native Messaging Host сообщения не больше 1 МБ.
        // Если ответ не помещается, отправляем понятную ошибку вместо обрыва канала.
        if (bytes.Length > MaxHostMessageBytes)
        {
            bytes = Encoding.UTF8.GetBytes(Json.Serialize(Error("response_too_large", "Ответ слишком большой для передачи в расширение.")));
        }
        byte[] length = BitConverter.GetBytes(bytes.Length);
        Stream stdout = Console.OpenStandardOutput();
        stdout.Write(length, 0, 4);
        stdout.Write(bytes, 0, bytes.Length);
        stdout.Flush();
    }

    private static string GetCoreVersion()
    {
        try
        {
            if (File.Exists(CoreVersionPath))
            {
                string version = File.ReadAllText(CoreVersionPath).Trim();
                if (version.Length > 0) return "Xray-core " + version;
            }
        }
        catch { }
        return "Xray-core";
    }

    private static Dictionary<string, object> Fetch(Dictionary<string, object> message)
    {
        string url = message.ContainsKey("url") ? Convert.ToString(message["url"]) : "";
        Uri uri;
        if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            return Error("invalid_url", "Некорректная ссылка подписки.");
        }
        string origin = uri.Scheme + "://" + uri.Authority;
        var handler = new HttpClientHandler();
        handler.UseProxy = false;
        handler.UseCookies = false;
        // Редиректы обрабатываем вручную: HWID-заголовки нельзя переносить на чужой адрес.
        handler.AllowAutoRedirect = false;
        handler.AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate;

        using (var client = new HttpClient(handler))
        using (var cts = new CancellationTokenSource(TimeSpan.FromSeconds(25)))
        {
            client.Timeout = System.Threading.Timeout.InfiniteTimeSpan;
            try
            {
                Uri current = uri;
                for (int hop = 0; hop <= 5; hop++)
                {
                    using (var request = new HttpRequestMessage(HttpMethod.Get, current))
                    {
                        // v2rayNG UA возвращает расширенный JSON с правилами маршрутизации и ссылками на базы geodata.
                        request.Headers.TryAddWithoutValidation("User-Agent", "v2rayNG/1.10.5");
                        request.Headers.TryAddWithoutValidation("Accept", "*/*");
                        // Заголовки HWID отправляются в подписку; на редиректах — только в пределах того же origin.
                        bool sameOrigin = string.Equals(current.Scheme + "://" + current.Authority, origin, StringComparison.OrdinalIgnoreCase);
                        if (sameOrigin)
                        {
                            request.Headers.TryAddWithoutValidation("x-hwid", GetHwid());
                            request.Headers.TryAddWithoutValidation("x-device-os", "Windows");
                            request.Headers.TryAddWithoutValidation("x-ver-os", Environment.OSVersion.Version.ToString());
                            request.Headers.TryAddWithoutValidation("x-device-model", GetDeviceModel());
                        }
                        using (HttpResponseMessage response = client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cts.Token).GetAwaiter().GetResult())
                        {
                            int status = (int)response.StatusCode;
                            if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308)
                            {
                                Uri location = response.Headers.Location;
                                if (location == null)
                                {
                                    return Error("fetch_failed", "Сервер подписки вернул редирект без адреса.");
                                }
                                if (!location.IsAbsoluteUri) location = new Uri(current, location);
                                if (location.Scheme != Uri.UriSchemeHttp && location.Scheme != Uri.UriSchemeHttps)
                                {
                                    return Error("fetch_failed", "Сервер подписки перенаправил на неподдерживаемый адрес.");
                                }
                                if (current.Scheme == Uri.UriSchemeHttps && location.Scheme == Uri.UriSchemeHttp)
                                {
                                    return Error("fetch_failed", "Сервер подписки перенаправил на незащищённый адрес.");
                                }
                                if (hop == 5)
                                {
                                    return Error("fetch_failed", "Слишком много перенаправлений при загрузке подписки.");
                                }
                                current = location;
                                continue;
                            }
                            byte[] raw;
                            using (Stream stream = response.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                            using (var memory = new MemoryStream())
                            {
                                byte[] buffer = new byte[16384];
                                while (true)
                                {
                                    int read = stream.ReadAsync(buffer, 0, buffer.Length, cts.Token).GetAwaiter().GetResult();
                                    if (read <= 0) break;
                                    if (memory.Length + read > MaxFetchBytes)
                                    {
                                        return Error("fetch_too_large", "Ответ сервера подписки слишком большой.");
                                    }
                                    memory.Write(buffer, 0, read);
                                }
                                raw = memory.ToArray();
                            }
                            var headers = new Dictionary<string, object>();
                            foreach (KeyValuePair<string, IEnumerable<string>> h in response.Headers)
                            {
                                headers[h.Key.ToLowerInvariant()] = string.Join(", ", h.Value);
                            }
                            foreach (KeyValuePair<string, IEnumerable<string>> h in response.Content.Headers)
                            {
                                headers[h.Key.ToLowerInvariant()] = string.Join(", ", h.Value);
                            }
                            var extra = new Dictionary<string, object>();
                            extra["status"] = status;
                            extra["headers"] = headers;
                            extra["body"] = Encoding.UTF8.GetString(raw);
                            return Ok(extra);
                        }
                    }
                }
                return Error("fetch_failed", "Слишком много перенаправлений при загрузке подписки.");
            }
            catch (Exception ex)
            {
                return Error("fetch_failed", "Не удалось подключиться к серверу подписки: " + ex.Message);
            }
        }
    }

    private static string GetHwid()
    {
        // Один и тот же HWID для всех установок: в кабинете устройство отображается как sigilhostbrowser.
        try
        {
            string saved = File.Exists(HwidPath) ? File.ReadAllText(HwidPath).Trim() : "";
            if (!string.Equals(saved, HwidValue, StringComparison.Ordinal))
            {
                File.WriteAllText(HwidPath, HwidValue, new UTF8Encoding(false));
            }
        }
        catch { }
        return HwidValue;
    }

    private static string GetDeviceModel()
    {
        string model = "";
        try
        {
            using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Control\SystemInformation"))
            {
                if (key != null) model = Convert.ToString(key.GetValue("SystemProductName")) ?? "";
            }
            if (model.Trim().Length == 0)
            {
                using (RegistryKey key = Registry.LocalMachine.OpenSubKey(@"HARDWARE\DESCRIPTION\System\BIOS"))
                {
                    if (key != null) model = Convert.ToString(key.GetValue("SystemProductName")) ?? "";
                }
            }
        }
        catch { }

        var builder = new StringBuilder();
        foreach (char c in model.Trim())
        {
            if (c >= 32 && c < 127) builder.Append(c);
            if (builder.Length >= 64) break;
        }
        string clean = builder.ToString().Trim();
        return clean.Length >= 2 ? clean : "Windows PC";
    }

    private static int ReadPid()
    {
        try
        {
            if (!File.Exists(PidPath)) return 0;
            int pid;
            return int.TryParse(File.ReadAllText(PidPath).Trim(), out pid) ? pid : 0;
        }
        catch
        {
            return 0;
        }
    }

    private static bool IsOurXray(Process process)
    {
        try
        {
            if (!string.Equals(process.ProcessName, "xray", StringComparison.OrdinalIgnoreCase)) return false;
            string path = Path.GetFullPath(process.MainModule.FileName);
            return string.Equals(path, XrayExe, StringComparison.OrdinalIgnoreCase);
        }
        catch
        {
            return false;
        }
    }

    private static Dictionary<string, object> Status()
    {
        Mutex statusLock = AcquireXrayLock(8000);
        if (statusLock == null) return Error("xray_busy", "Помощник занят другой операцией. Повторите попытку.");
        try
        {
            CleanupStalePingProcess();
            CleanupStalePingFiles();
            int pid = ReadPid();
            bool running = false;
            if (pid > 0)
            {
                try
                {
                    Process process = Process.GetProcessById(pid);
                    running = !process.HasExited && IsOurXray(process);
                }
                catch
                {
                    running = false;
                }
            }
            if (!running)
            {
                try { File.Delete(PidPath); } catch { }
            }
            var extra = new Dictionary<string, object>();
            extra["running"] = running;
            extra["pid"] = running ? pid : 0;
            extra["core"] = GetCoreVersion();
            extra["version"] = AppVersion;
            extra["update"] = ReadUpdateResult();
            return Ok(extra);
        }
        finally
        {
            ReleaseXrayLock(statusLock);
        }
    }

    private static Dictionary<string, object> ReadUpdateResult()
    {
        try
        {
            string path = Path.Combine(DataDir, "update-result.json");
            if (!File.Exists(path)) return null;
            string text = File.ReadAllText(path).Trim().TrimStart('\uFEFF');
            if (text.Length == 0) return null;
            return Json.Deserialize<Dictionary<string, object>>(text);
        }
        catch
        {
            return null;
        }
    }

    private static void StopInternal()
    {
        int pid = ReadPid();
        if (pid > 0)
        {
            try
            {
                Process process = Process.GetProcessById(pid);
                if (!process.HasExited && IsOurXray(process))
                {
                    process.Kill();
                    process.WaitForExit(3000);
                }
            }
            catch { }
        }
        try { File.Delete(PidPath); } catch { }
    }

    private static Mutex AcquireXrayLock(int timeoutMs)
    {
        Mutex mutex = new Mutex(false, "Local\\SigilHostBrowser-Xray");
        try
        {
            if (mutex.WaitOne(timeoutMs)) return mutex;
        }
        catch (AbandonedMutexException)
        {
            return mutex;
        }
        catch { }
        try { mutex.Dispose(); } catch { }
        return null;
    }

    private static void ReleaseXrayLock(Mutex mutex)
    {
        if (mutex == null) return;
        try { mutex.ReleaseMutex(); } catch { }
        try { mutex.Dispose(); } catch { }
    }

    private static IntPtr CreateKillOnCloseJob()
    {
        IntPtr job = CreateJobObject(IntPtr.Zero, null);
        if (job == IntPtr.Zero) return IntPtr.Zero;
        var info = new JOBOBJECT_EXTENDED_LIMIT_INFORMATION();
        info.BasicLimitInformation.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        int size = Marshal.SizeOf(typeof(JOBOBJECT_EXTENDED_LIMIT_INFORMATION));
        IntPtr ptr = Marshal.AllocHGlobal(size);
        try
        {
            Marshal.StructureToPtr(info, ptr, false);
            if (!SetInformationJobObject(job, 9, ptr, (uint)size))
            {
                CloseHandle(job);
                return IntPtr.Zero;
            }
        }
        catch
        {
            CloseHandle(job);
            return IntPtr.Zero;
        }
        finally
        {
            Marshal.FreeHGlobal(ptr);
        }
        return job;
    }

    private static void CleanupStalePingFiles()
    {
        try
        {
            DateTime cutoff = DateTime.UtcNow.AddMinutes(-10);
            foreach (string file in Directory.GetFiles(DataDir, "ping-*"))
            {
                try
                {
                    string name = Path.GetFileName(file).ToLowerInvariant();
                    if (!name.EndsWith(".json") && !name.EndsWith(".log")) continue;
                    if (File.GetLastWriteTimeUtc(file) < cutoff) File.Delete(file);
                }
                catch { }
            }
        }
        catch { }
    }

    private static string GetProcessCommandLine(int pid)
    {
        try
        {
            using (var searcher = new ManagementObjectSearcher("SELECT CommandLine FROM Win32_Process WHERE ProcessId = " + pid))
            using (ManagementObjectCollection results = searcher.Get())
            {
                foreach (ManagementObject item in results)
                {
                    object value = item["CommandLine"];
                    return value == null ? "" : Convert.ToString(value);
                }
            }
        }
        catch { }
        return "";
    }

    private static void CleanupStalePingProcess()
    {
        try
        {
            if (!File.Exists(PingPidPath)) return;
            string[] lines = File.ReadAllLines(PingPidPath);
            int pid;
            if (lines.Length == 0 || !int.TryParse(lines[0].Trim(), out pid) || pid <= 0)
            {
                try { File.Delete(PingPidPath); } catch { }
                return;
            }
            // Активный пинг снимает запись сам; чистим только заведомо устаревшую.
            try
            {
                if ((DateTime.UtcNow - File.GetLastWriteTimeUtc(PingPidPath)).TotalMinutes < 10) return;
            }
            catch { }
            Process process = null;
            try
            {
                process = Process.GetProcessById(pid);
            }
            catch { process = null; }
            if (process != null && !process.HasExited && pid != ReadPid() && IsOurXray(process))
            {
                // Останавливаем только xray, запущенный с нашим ping-конфигом.
                string configPath = lines.Length > 1 ? lines[1].Trim() : "";
                string commandLine = GetProcessCommandLine(pid);
                bool verified = configPath.Length > 0
                    ? commandLine.IndexOf(configPath, StringComparison.OrdinalIgnoreCase) >= 0
                    : commandLine.IndexOf("ping-", StringComparison.OrdinalIgnoreCase) >= 0;
                if (verified)
                {
                    try
                    {
                        process.Kill();
                        process.WaitForExit(3000);
                    }
                    catch { }
                }
            }
            try { File.Delete(PingPidPath); } catch { }
        }
        catch { }
    }

    private static List<string> ReadStringList(Dictionary<string, object> message, string key)
    {
        var list = new List<string>();
        object raw;
        var items = message.TryGetValue(key, out raw) ? raw as System.Collections.IEnumerable : null;
        if (items == null || raw is string) return list;
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (object item in items)
        {
            string value = (Convert.ToString(item) ?? "").Trim();
            if (value.Length == 0) continue;
            value = value.ToUpperInvariant();
            if (seen.Add(value)) list.Add(value);
        }
        return list;
    }

    private static void WriteVarint(List<byte> buffer, int value)
    {
        uint current = (uint)value;
        while (current >= 0x80)
        {
            buffer.Add((byte)(current | 0x80));
            current >>= 7;
        }
        buffer.Add((byte)current);
    }

    // Заглушка geodata: валидный protobuf с пустыми списками для кодов, на которые ссылаются правила.
    private static byte[] BuildPlaceholder(List<string> codes)
    {
        var result = new List<byte>();
        foreach (string code in codes)
        {
            byte[] text = Encoding.ASCII.GetBytes(code);
            if (text.Length == 0 || text.Length > 120) continue;
            var entry = new List<byte>();
            entry.Add(0x0A);
            entry.Add((byte)text.Length);
            entry.AddRange(text);
            result.Add(0x0A);
            WriteVarint(result, entry.Count);
            result.AddRange(entry);
        }
        return result.ToArray();
    }

    private static bool TryReadUrl(Dictionary<string, object> assets, string key, out string url)
    {
        url = "";
        if (assets == null) return false;
        object raw;
        if (!assets.TryGetValue(key, out raw)) return false;
        string value = (Convert.ToString(raw) ?? "").Trim();
        Uri uri;
        if (value.Length == 0 || !Uri.TryCreate(value, UriKind.Absolute, out uri)) return false;
        if (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps) return false;
        url = value;
        return true;
    }

    private static bool IsBlockedAddress(IPAddress address)
    {
        if (address == null) return true;
        if (address.IsIPv4MappedToIPv6) address = address.MapToIPv4();
        if (IPAddress.IsLoopback(address)) return true;
        if (address.AddressFamily == AddressFamily.InterNetwork)
        {
            byte[] b = address.GetAddressBytes();
            if (b[0] == 0 || b[0] == 10 || b[0] == 127) return true;
            if (b[0] == 100 && b[1] >= 64 && b[1] <= 127) return true;
            if (b[0] == 169 && b[1] == 254) return true;
            if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return true;
            if (b[0] == 192 && b[1] == 168) return true;
            if (b[0] == 192 && b[1] == 0 && b[2] == 0) return true;
            // 198.18.0.0/15 не блокируем: TUN-клиенты (Clash, mihomo, sing-box) выдают из него
            // fake-IP адреса, и иначе загрузка обновлений и geoip/geosite за таким VPN ломается.
            if (b[0] >= 224) return true;
            return false;
        }
        if (address.Equals(IPAddress.IPv6Any) || address.Equals(IPAddress.IPv6Loopback)) return true;
        if (address.IsIPv6LinkLocal || address.IsIPv6SiteLocal || address.IsIPv6Multicast || address.IsIPv6Teredo) return true;
        byte[] v6 = address.GetAddressBytes();
        // fc00::/7 — уникальные локальные адреса.
        if ((v6[0] & 0xFE) == 0xFC) return true;
        return false;
    }

    private static bool IsPublicHttpUri(Uri uri)
    {
        if (uri == null || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps)) return false;
        string host = uri.DnsSafeHost;
        if (string.IsNullOrEmpty(host)) return false;
        IPAddress literal;
        string candidate = host.Trim('[', ']');
        if (IPAddress.TryParse(candidate, out literal))
        {
            return !IsBlockedAddress(literal);
        }
        try
        {
            IPAddress[] addresses = Dns.GetHostAddresses(host);
            if (addresses == null || addresses.Length == 0) return false;
            for (int i = 0; i < addresses.Length; i++)
            {
                if (IsBlockedAddress(addresses[i])) return false;
            }
            return true;
        }
        catch
        {
            return false;
        }
    }

    private static byte[] DownloadBytes(string url, int timeoutSeconds, int maxBytes)
    {
        Uri uri;
        if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || !IsPublicHttpUri(uri))
        {
            throw new Exception("Адрес загрузки недопустим.");
        }
        var handler = new HttpClientHandler();
        handler.UseProxy = false;
        handler.UseCookies = false;
        // Редиректы обрабатываем вручную, чтобы проверять каждый адрес назначения.
        handler.AllowAutoRedirect = false;
        using (var client = new HttpClient(handler))
        using (var cts = new CancellationTokenSource(TimeSpan.FromSeconds(timeoutSeconds)))
        {
            // Общий таймаут покрывает и ожидание заголовков, и чтение тела ответа.
            client.Timeout = System.Threading.Timeout.InfiniteTimeSpan;
            Uri current = uri;
            for (int hop = 0; hop <= 5; hop++)
            {
                if (hop > 0 && !IsPublicHttpUri(current)) throw new Exception("Адрес перенаправления недопустим.");
                using (var request = new HttpRequestMessage(HttpMethod.Get, current))
                {
                    request.Headers.TryAddWithoutValidation("User-Agent", "SigilHostBrowser/" + AppVersion);
                    request.Headers.TryAddWithoutValidation("Accept", "*/*");
                    using (HttpResponseMessage response = client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cts.Token).GetAwaiter().GetResult())
                    {
                        int status = (int)response.StatusCode;
                        if (status == 301 || status == 302 || status == 303 || status == 307 || status == 308)
                        {
                            Uri location = response.Headers.Location;
                            if (location == null) throw new Exception("Сервер вернул редирект без адреса.");
                            if (!location.IsAbsoluteUri) location = new Uri(current, location);
                            if (location.Scheme != Uri.UriSchemeHttp && location.Scheme != Uri.UriSchemeHttps)
                            {
                                throw new Exception("Редирект на неподдерживаемый адрес.");
                            }
                            if (current.Scheme == Uri.UriSchemeHttps && location.Scheme == Uri.UriSchemeHttp)
                            {
                                throw new Exception("Редирект на незащищённый адрес.");
                            }
                            if (hop == 5) throw new Exception("Слишком много перенаправлений.");
                            current = location;
                            continue;
                        }
                        if (!response.IsSuccessStatusCode) throw new Exception("HTTP " + status);
                        long? declared = response.Content.Headers.ContentLength;
                        if (declared.HasValue && declared.Value > maxBytes) throw new Exception("Файл больше допустимого размера.");
                        // При отмене токена закрываем ответ, чтобы разблокировать чтение из сети.
                        using (cts.Token.Register(delegate { try { response.Dispose(); } catch { } }))
                        using (Stream stream = response.Content.ReadAsStreamAsync().GetAwaiter().GetResult())
                        using (var memory = new MemoryStream())
                        {
                            byte[] buffer = new byte[65536];
                            int read;
                            while (true)
                            {
                                read = stream.ReadAsync(buffer, 0, buffer.Length, cts.Token).GetAwaiter().GetResult();
                                if (read <= 0) break;
                                if (memory.Length + read > maxBytes) throw new Exception("Файл больше допустимого размера.");
                                memory.Write(buffer, 0, read);
                            }
                            return memory.ToArray();
                        }
                    }
                }
            }
            throw new Exception("Слишком много перенаправлений.");
        }
    }

    private static byte[] GunzipIfNeeded(byte[] data, int maxBytes)
    {
        if (data == null || data.Length < 2 || data[0] != 0x1F || data[1] != 0x8B) return data;
        using (var input = new MemoryStream(data))
        using (var gzip = new GZipStream(input, CompressionMode.Decompress))
        using (var output = new MemoryStream())
        {
            byte[] buffer = new byte[65536];
            int read;
            while ((read = gzip.Read(buffer, 0, buffer.Length)) > 0)
            {
                if (output.Length + read > maxBytes) throw new Exception("Распакованный файл больше допустимого размера.");
                output.Write(buffer, 0, read);
            }
            return output.ToArray();
        }
    }

    private static void WriteFileAtomic(string path, byte[] data)
    {
        string tmp = path + "." + Guid.NewGuid().ToString("N") + ".tmp";
        try
        {
            File.WriteAllBytes(tmp, data);
            if (File.Exists(path))
            {
                try
                {
                    File.Replace(tmp, path, null);
                    return;
                }
                catch
                {
                    File.Delete(path);
                }
            }
            File.Move(tmp, path);
        }
        finally
        {
            try { if (File.Exists(tmp)) File.Delete(tmp); } catch { }
        }
    }

    private static string SyncOneAsset(string kind, string targetPath, string url, bool force, List<string> codes)
    {
        bool exists = File.Exists(targetPath);
        long existingLength = exists ? new FileInfo(targetPath).Length : 0;
        bool hasData = existingLength > 0;
        // Заглушка всегда крошечная; настоящие geoip/geosite весят десятки килобайт и больше.
        bool looksPlaceholder = existingLength < 2048;
        // Настоящую базу geodata никогда не затираем заглушкой: без URL она просто остаётся как есть.
        if (hasData && !looksPlaceholder)
        {
            bool stale = force;
            if (!stale)
            {
                try
                {
                    stale = (DateTime.UtcNow - File.GetLastWriteTimeUtc(targetPath)).TotalHours >= 24;
                }
                catch
                {
                    stale = false;
                }
            }
            if (url.Length == 0 || !stale) return "kept";
        }
        if (url.Length > 0)
        {
            try
            {
                byte[] raw = DownloadBytes(url, 40, MaxAssetDownloadBytes);
                byte[] data = GunzipIfNeeded(raw, MaxAssetUnpackedBytes);
                if (data.Length == 0) throw new Exception("Пустой файл.");
                WriteFileAtomic(targetPath, data);
                return "subscription";
            }
            catch
            {
                if (hasData && !looksPlaceholder) return "kept";
            }
        }
        if (hasData && !looksPlaceholder) return "kept";
        WritePlaceholder(targetPath, codes);
        return "placeholder";
    }

    private static void WritePlaceholder(string path, List<string> codes)
    {
        try
        {
            WriteFileAtomic(path, BuildPlaceholder(codes));
        }
        catch { }
    }

    private static Dictionary<string, object> SyncAssets(Dictionary<string, object> message)
    {
        Dictionary<string, object> assets = message.ContainsKey("assets") ? ToDictionary(message["assets"]) : null;
        bool force = !message.ContainsKey("force") || Convert.ToBoolean(message["force"]);
        string geoipUrl;
        if (!TryReadUrl(assets, "geoip", out geoipUrl)) geoipUrl = "";
        string geositeUrl;
        if (!TryReadUrl(assets, "geosite", out geositeUrl)) geositeUrl = "";

        List<string> geoipCodes = ReadStringList(message, "geoipCodes");
        if (!geoipCodes.Contains("PRIVATE")) geoipCodes.Add("PRIVATE");
        List<string> geositeCodes = ReadStringList(message, "geositeCodes");

        var extra = new Dictionary<string, object>();
        extra["geoip"] = SyncOneAsset("geoip", GeoipPath, geoipUrl, force, geoipCodes);
        extra["geosite"] = SyncOneAsset("geosite", GeositePath, geositeUrl, force, geositeCodes);
        return Ok(extra);
    }

    private static List<Dictionary<string, object>> ReadTargets(Dictionary<string, object> message)
    {
        var targets = new List<Dictionary<string, object>>();
        object raw;
        var rawList = message.TryGetValue("targets", out raw) ? raw as System.Collections.IEnumerable : null;
        if (rawList == null || raw is string) return targets;
        foreach (object item in rawList) targets.Add(ToDictionary(item));
        return targets;
    }

    private static string TargetKey(Dictionary<string, object> dict, int index)
    {
        if (dict == null) return "#" + index;
        string key = dict.ContainsKey("key") ? (Convert.ToString(dict["key"]) ?? "").Trim() : "";
        if (key.Length > 0) return key;
        string address = dict.ContainsKey("address") ? (Convert.ToString(dict["address"]) ?? "").Trim() : "";
        string port = dict.ContainsKey("port") ? (Convert.ToString(dict["port"]) ?? "").Trim() : "";
        return address.Length > 0 ? address + ":" + port : "#" + index;
    }

    private static Dictionary<string, object> PingTargets(Dictionary<string, object> message)
    {
        var totalWatch = Stopwatch.StartNew();
        CleanupStalePingProcess();
        CleanupStalePingFiles();
        var targets = ReadTargets(message);
        var results = new Dictionary<string, object>();
        for (int i = 0; i < targets.Count; i++) results[TargetKey(targets[i], i)] = -1;

        string url = message.ContainsKey("url") ? (Convert.ToString(message["url"]) ?? "").Trim() : "";
        if (url.Length == 0) url = DefaultPingUrl;
        Uri testUri;
        if (!Uri.TryCreate(url, UriKind.Absolute, out testUri) || (testUri.Scheme != Uri.UriSchemeHttp && testUri.Scheme != Uri.UriSchemeHttps))
        {
            return Error("invalid_ping_url", "Некорректный URL теста. Нужен адрес http:// или https://.");
        }

        // Бюджет общий на всю проверку всех серверов, а не на каждый сервер отдельно.
        int budgetMs = DefaultPingBudgetMs;
        object rawBudget;
        if (message.TryGetValue("budgetMs", out rawBudget))
        {
            int requestedBudget;
            if (int.TryParse(Convert.ToString(rawBudget), out requestedBudget) && requestedBudget > 0)
            {
                budgetMs = Math.Min(requestedBudget, MaxPingBudgetMs);
            }
        }
        int timeoutMs = budgetMs;
        object rawTimeout;
        if (message.TryGetValue("timeoutMs", out rawTimeout))
        {
            int requestedTimeout;
            if (int.TryParse(Convert.ToString(rawTimeout), out requestedTimeout) && requestedTimeout > 0)
            {
                timeoutMs = Math.Min(requestedTimeout, MaxPingTimeoutMs);
            }
        }
        // Небольшой резерв на остановку xray и очистку временных файлов, чтобы
        // итоговый ответ укладывался в заявленный бюджет.
        int cleanupReserveMs = budgetMs > 1000 ? 250 : 0;
        int measureDeadlineMs = Math.Max(1, budgetMs - cleanupReserveMs);

        var uniqueKeys = new List<string>();
        var uniqueOutbounds = new List<Dictionary<string, object>>();
        var indexByKey = new Dictionary<string, int>(StringComparer.Ordinal);
        for (int t = 0; t < targets.Count; t++)
        {
            Dictionary<string, object> dict = targets[t];
            string key = TargetKey(dict, t);
            if (dict == null || key.StartsWith("#") || indexByKey.ContainsKey(key)) continue;
            Dictionary<string, object> outbound = dict.ContainsKey("outbound") ? ToDictionary(dict["outbound"]) : null;
            if (outbound == null) continue;
            string protocol = outbound.ContainsKey("protocol") ? (Convert.ToString(outbound["protocol"]) ?? "").Trim() : "";
            if (protocol.Length == 0) continue;
            indexByKey[key] = uniqueOutbounds.Count;
            uniqueKeys.Add(key);
            uniqueOutbounds.Add(outbound);
        }

        if (uniqueOutbounds.Count == 0)
        {
            var empty = new Dictionary<string, object>();
            empty["results"] = results;
            return Ok(empty);
        }
        if (!File.Exists(XrayExe)) return Error("xray_missing", "Не удалось проверить пинг: не найден xray.exe.");

        var ports = new List<int>();
        var usedPorts = new HashSet<int>();
        for (int i = 0; i < uniqueOutbounds.Count; i++)
        {
            int port = 0;
            for (int tries = 0; tries < 20; tries++)
            {
                port = GetFreeTcpPort();
                if (usedPorts.Add(port)) break;
            }
            ports.Add(port);
        }

        var inbounds = new List<object>();
        var outbounds = new List<object>();
        var rules = new List<object>();
        for (int i = 0; i < uniqueOutbounds.Count; i++)
        {
            string inTag = "ping-in-" + i;
            string outTag = "ping-out-" + i;

            var inbound = new Dictionary<string, object>();
            inbound["tag"] = inTag;
            inbound["listen"] = "127.0.0.1";
            inbound["port"] = ports[i];
            inbound["protocol"] = "http";
            inbound["settings"] = new Dictionary<string, object>();
            inbounds.Add(inbound);

            var outbound = new Dictionary<string, object>();
            foreach (KeyValuePair<string, object> pair in uniqueOutbounds[i])
            {
                if (string.Equals(pair.Key, "mux", StringComparison.OrdinalIgnoreCase)) continue;
                outbound[pair.Key] = pair.Value;
            }
            outbound["tag"] = outTag;
            // В Xray 26 mux для VLESS/VMess задаётся в settings.multiplex; при пинге он всегда выключен.
            Dictionary<string, object> sourceSettings = outbound.ContainsKey("settings") ? ToDictionary(outbound["settings"]) : null;
            var settings = new Dictionary<string, object>();
            if (sourceSettings != null)
            {
                foreach (KeyValuePair<string, object> pair in sourceSettings) settings[pair.Key] = pair.Value;
            }
            var multiplex = new Dictionary<string, object>();
            multiplex["enabled"] = false;
            settings["multiplex"] = multiplex;
            outbound["settings"] = settings;
            outbounds.Add(outbound);

            var rule = new Dictionary<string, object>();
            rule["type"] = "field";
            rule["inboundTag"] = new object[] { inTag };
            rule["outboundTag"] = outTag;
            rules.Add(rule);
        }

        var config = new Dictionary<string, object>();
        var log = new Dictionary<string, object>();
        log["loglevel"] = "warning";
        string token = Guid.NewGuid().ToString("N");
        string pingConfigPath = Path.Combine(DataDir, "ping-" + token + ".json");
        string pingLogPath = Path.Combine(DataDir, "ping-" + token + ".log");
        log["error"] = pingLogPath;
        config["log"] = log;
        config["inbounds"] = inbounds.ToArray();
        config["outbounds"] = outbounds.ToArray();
        var routing = new Dictionary<string, object>();
        routing["domainStrategy"] = "AsIs";
        routing["rules"] = rules.ToArray();
        config["routing"] = routing;

        Process process = null;
        IntPtr job = IntPtr.Zero;
        int pingPid = 0;
        try
        {
            File.WriteAllText(pingConfigPath, Json.Serialize(config), new UTF8Encoding(false));

            var startInfo = new ProcessStartInfo();
            startInfo.FileName = XrayExe;
            startInfo.Arguments = "run -c \"" + pingConfigPath + "\"";
            startInfo.WorkingDirectory = DataDir;
            startInfo.UseShellExecute = true;
            startInfo.WindowStyle = ProcessWindowStyle.Hidden;
            try
            {
                process = Process.Start(startInfo);
            }
            catch (Exception ex)
            {
                return Error("xray_start_failed", "Не удалось запустить xray.exe: " + ex.Message);
            }
            if (process == null) return Error("xray_start_failed", "Не удалось запустить xray.exe.");
            pingPid = process.Id;

            // Если процесс-помощник будет завершён (Chrome закроет канал), job убьёт и ping-xray.
            job = CreateKillOnCloseJob();
            if (job != IntPtr.Zero)
            {
                try { AssignProcessToJobObject(job, process.Handle); } catch { }
            }
            try
            {
                File.WriteAllText(PingPidPath, pingPid.ToString() + "\n" + pingConfigPath, new UTF8Encoding(false));
            }
            catch { }

            int startupTimeout = Math.Min(8000, measureDeadlineMs - (int)totalWatch.ElapsedMilliseconds);
            if (startupTimeout <= 0 || !WaitForPorts(ports, process, startupTimeout))
            {
                try
                {
                    if (process.HasExited) process.WaitForExit(500);
                }
                catch { }
                string tail = process.HasExited ? ReadTail(pingLogPath, 1500) : "";
                return Error("xray_start_failed", "Xray не запустился для проверки пинга." + (tail.Length > 0 ? " " + tail : ""));
            }

            // Прогрев HttpClient на заведомо закрытом локальном порту, чтобы первый замер не включал JIT.
            int warmupTimeout = Math.Min(1000, measureDeadlineMs - (int)totalWatch.ElapsedMilliseconds);
            if (warmupTimeout > 0) MeasureProxy(GetFreeTcpPort(), testUri, warmupTimeout);

            bool stream = false;
            object rawStream;
            if (message.TryGetValue("stream", out rawStream))
            {
                try { stream = Convert.ToBoolean(rawStream); } catch { stream = false; }
            }

            // Все серверы проверяются параллельно: общий дедлайн ограничивает всю проверку,
            // поэтому один медленный сервер не задерживает остальные и не растягивает время.
            int remainingForTargets = measureDeadlineMs - (int)totalWatch.ElapsedMilliseconds;
            if (remainingForTargets < 1) remainingForTargets = 1;
            int perTargetTimeout = Math.Min(timeoutMs, remainingForTargets);
            var pendingTasks = new List<Task<int>>();
            var pendingIndices = new List<int>();
            for (int i = 0; i < uniqueOutbounds.Count; i++)
            {
                pendingTasks.Add(MeasureProxyAsync(ports[i], testUri, perTargetTimeout));
                pendingIndices.Add(i);
            }

            int[] values = new int[uniqueOutbounds.Count];
            for (int i = 0; i < values.Length; i++) values[i] = -1;
            bool clientGone = false;
            while (pendingTasks.Count > 0)
            {
                int remainingMs = measureDeadlineMs - (int)totalWatch.ElapsedMilliseconds;
                if (remainingMs <= 0) break;
                Task[] wait = new Task[pendingTasks.Count];
                for (int i = 0; i < wait.Length; i++) wait[i] = pendingTasks[i];
                int doneIndex = Task.WaitAny(wait, remainingMs);
                if (doneIndex < 0 || doneIndex >= pendingTasks.Count) break;
                int targetIndex = pendingIndices[doneIndex];
                Task<int> doneTask = pendingTasks[doneIndex];
                pendingTasks.RemoveAt(doneIndex);
                pendingIndices.RemoveAt(doneIndex);
                int ms = -1;
                try
                {
                    if (doneTask.Status == TaskStatus.RanToCompletion) ms = doneTask.Result;
                }
                catch { ms = -1; }
                values[targetIndex] = ms;
                results[uniqueKeys[targetIndex]] = ms;
                if (stream)
                {
                    var progress = new Dictionary<string, object>();
                    progress["progress"] = true;
                    progress["key"] = uniqueKeys[targetIndex];
                    progress["ms"] = ms;
                    progress["index"] = targetIndex;
                    progress["total"] = uniqueOutbounds.Count;
                    try
                    {
                        WriteMessage(Ok(progress));
                    }
                    catch
                    {
                        clientGone = true;
                        break;
                    }
                }
            }
            if (clientGone) return Error("ping_canceled", "Расширение закрыло соединение во время проверки пинга.");

            for (int i = 0; i < uniqueKeys.Count; i++)
            {
                results[uniqueKeys[i]] = values[i];
            }
            var extra = new Dictionary<string, object>();
            extra["results"] = results;
            extra["timeoutMs"] = timeoutMs;
            extra["budgetMs"] = budgetMs;
            return Ok(extra);
        }
        finally
        {
            if (process != null)
            {
                try
                {
                    if (!process.HasExited)
                    {
                        process.Kill();
                        process.WaitForExit(3000);
                    }
                }
                catch { }
                try { process.Dispose(); } catch { }
            }
            if (job != IntPtr.Zero)
            {
                try { CloseHandle(job); } catch { }
            }
            try
            {
                if (pingPid > 0 && File.Exists(PingPidPath))
                {
                    string owner = pingPid.ToString() + "\n";
                    if (File.ReadAllText(PingPidPath).StartsWith(owner, StringComparison.Ordinal)) File.Delete(PingPidPath);
                }
            }
            catch { }
            try { File.Delete(pingConfigPath); } catch { }
            try { File.Delete(pingLogPath); } catch { }
        }
    }

    private static int GetFreeTcpPort()
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        int port = ((IPEndPoint)listener.LocalEndpoint).Port;
        listener.Stop();
        return port;
    }

    private static bool CanConnectLocal(int port, int timeoutMs)
    {
        try
        {
            using (var client = new TcpClient())
            {
                IAsyncResult ar = client.BeginConnect(IPAddress.Loopback, port, null, null);
                if (!ar.AsyncWaitHandle.WaitOne(timeoutMs)) return false;
                try
                {
                    client.EndConnect(ar);
                }
                catch
                {
                    return false;
                }
                return true;
            }
        }
        catch
        {
            return false;
        }
    }

    private static bool WaitForPorts(List<int> ports, Process process, int timeoutMs)
    {
        bool[] ready = new bool[ports.Count];
        int remaining = ports.Count;
        var watch = Stopwatch.StartNew();
        while (watch.ElapsedMilliseconds < timeoutMs)
        {
            try
            {
                if (process != null && process.HasExited) return false;
            }
            catch { }
            for (int i = 0; i < ports.Count; i++)
            {
                if (ready[i]) continue;
                if (CanConnectLocal(ports[i], 120))
                {
                    ready[i] = true;
                    remaining--;
                }
            }
            if (remaining == 0) return true;
            Thread.Sleep(40);
        }
        return remaining == 0;
    }

    private static int MeasureProxy(int localPort, Uri testUri, int timeoutMs)
    {
        try
        {
            var proxy = new WebProxy(new Uri("http://127.0.0.1:" + localPort), false);
            var handler = new HttpClientHandler();
            handler.Proxy = proxy;
            handler.UseProxy = true;
            handler.UseCookies = false;
            handler.AllowAutoRedirect = false;
            handler.AutomaticDecompression = DecompressionMethods.None;
            using (handler)
            using (var client = new HttpClient(handler))
            using (var request = new HttpRequestMessage(HttpMethod.Get, testUri))
            {
                client.Timeout = TimeSpan.FromMilliseconds(timeoutMs);
                request.Headers.TryAddWithoutValidation("User-Agent", "SigilHostBrowser/" + AppVersion);
                request.Headers.TryAddWithoutValidation("Cache-Control", "no-cache, no-store");
                request.Headers.TryAddWithoutValidation("Connection", "close");
                var watch = Stopwatch.StartNew();
                using (HttpResponseMessage response = client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead).GetAwaiter().GetResult())
                {
                    watch.Stop();
                    // Ошибки 4xx/5xx означают, что прокси не достучался до цели (или она недоступна).
                    if ((int)response.StatusCode >= 400) return -1;
                    int ms = (int)Math.Round(watch.Elapsed.TotalMilliseconds);
                    return ms < 1 ? 1 : ms;
                }
            }
        }
        catch
        {
            return -1;
        }
    }

    private static async Task<int> MeasureProxyAsync(int localPort, Uri testUri, int timeoutMs)
    {
        if (timeoutMs <= 0) return -1;
        try
        {
            var proxy = new WebProxy(new Uri("http://127.0.0.1:" + localPort), false);
            using (var handler = new HttpClientHandler())
            using (var client = new HttpClient(handler))
            using (var cts = new CancellationTokenSource())
            using (var request = new HttpRequestMessage(HttpMethod.Get, testUri))
            {
                handler.Proxy = proxy;
                handler.UseProxy = true;
                handler.UseCookies = false;
                handler.AllowAutoRedirect = false;
                handler.AutomaticDecompression = DecompressionMethods.None;
                client.Timeout = TimeSpan.FromMilliseconds(-1);
                cts.CancelAfter(timeoutMs);
                request.Headers.TryAddWithoutValidation("User-Agent", "SigilHostBrowser/" + AppVersion);
                request.Headers.TryAddWithoutValidation("Cache-Control", "no-cache, no-store");
                request.Headers.TryAddWithoutValidation("Connection", "close");
                var watch = Stopwatch.StartNew();
                using (HttpResponseMessage response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cts.Token).ConfigureAwait(false))
                {
                    watch.Stop();
                    // Ошибки 4xx/5xx означают, что прокси не достучался до цели (или она недоступна).
                    if ((int)response.StatusCode >= 400) return -1;
                    int ms = (int)Math.Round(watch.Elapsed.TotalMilliseconds);
                    return ms < 1 ? 1 : ms;
                }
            }
        }
        catch
        {
            return -1;
        }
    }

    private static Dictionary<string, object> ToDictionary(object item)
    {
        var typed = item as Dictionary<string, object>;
        if (typed != null) return typed;
        var generic = item as System.Collections.Generic.IDictionary<string, object>;
        if (generic != null)
        {
            var copy = new Dictionary<string, object>();
            foreach (KeyValuePair<string, object> pair in generic) copy[pair.Key] = pair.Value;
            return copy;
        }
        var untyped = item as System.Collections.IDictionary;
        if (untyped == null) return null;
        var result = new Dictionary<string, object>();
        foreach (System.Collections.DictionaryEntry pair in untyped) result[Convert.ToString(pair.Key)] = pair.Value;
        return result;
    }

    private static List<int> ReadInboundPorts(Dictionary<string, object> config)
    {
        var ports = new List<int>();
        object raw;
        if (config == null || !config.TryGetValue("inbounds", out raw)) return ports;
        var items = raw as System.Collections.IEnumerable;
        if (items == null || raw is string) return ports;
        foreach (object item in items)
        {
            Dictionary<string, object> inbound = ToDictionary(item);
            if (inbound == null) continue;
            object portRaw;
            if (!inbound.TryGetValue("port", out portRaw)) continue;
            int port;
            if (int.TryParse(Convert.ToString(portRaw), out port) && port > 0 && port <= 65535 && !ports.Contains(port)) ports.Add(port);
        }
        return ports;
    }

    private static Dictionary<string, object> Start(Dictionary<string, object> message)
    {
        if (!File.Exists(XrayExe)) return Error("xray_missing", "xray.exe не найден: " + XrayExe);
        object configObject;
        if (!message.TryGetValue("config", out configObject) || !(configObject is Dictionary<string, object>))
        {
            return Error("config_missing", "Не передана конфигурация Xray.");
        }
        var config = (Dictionary<string, object>)configObject;

        // Значки запуска/остановки сериализуются между процессами помощника: иначе два
        // параллельных start могли бы запустить два xray и потерять учёт одного из них.
        Mutex xrayLock = AcquireXrayLock(8000);
        if (xrayLock == null) return Error("xray_busy", "Помощник занят другой операцией. Повторите попытку.");
        try
        {
            // Перед запуском убедимся, что файлы geodata существуют: Xray требует их для правил geoip/geosite.
            if (!File.Exists(GeoipPath)) WritePlaceholder(GeoipPath, new List<string> { "PRIVATE" });
            if (!File.Exists(GeositePath)) WritePlaceholder(GeositePath, new List<string>());

            StopInternal();
            var log = new Dictionary<string, object>();
            log["loglevel"] = "warning";
            log["error"] = LogPath;
            config["log"] = log;
            try { File.Delete(LogPath); } catch { }
            File.WriteAllText(ConfigPath, Json.Serialize(config), new UTF8Encoding(false));

            var startInfo = new ProcessStartInfo();
            startInfo.FileName = XrayExe;
            startInfo.Arguments = "run -c \"" + ConfigPath + "\"";
            startInfo.WorkingDirectory = DataDir;
            // ShellExecute не передаёт дочернему процессу унаследованные дескрипторы,
            // иначе xray удерживал бы stdout хоста и Chrome не закрыл бы канал native messaging.
            startInfo.UseShellExecute = true;
            startInfo.WindowStyle = ProcessWindowStyle.Hidden;

            Process process;
            try
            {
                process = Process.Start(startInfo);
            }
            catch (Exception ex)
            {
                return Error("xray_start_failed", "Не удалось запустить xray.exe: " + ex.Message);
            }
            if (process == null) return Error("xray_start_failed", "Не удалось запустить xray.exe.");

            Thread.Sleep(900);
            if (process.HasExited)
            {
                string tail = ReadTail(LogPath, 1500);
                return Error("xray_exited", "Xray завершился при запуске." + (tail.Length > 0 ? " " + tail : ""));
            }

            try
            {
                File.WriteAllText(PidPath, process.Id.ToString(), new UTF8Encoding(false));
            }
            catch (Exception ex)
            {
                // Без PID-файла процесс Xray стал бы неуправляемым — завершаем его.
                try { if (!process.HasExited) process.Kill(); } catch { }
                return Error("xray_start_failed", "Не удалось сохранить PID процесса Xray: " + ex.Message);
            }

            // Процесс жив, но мог не успеть открыть локальный порт (например, занят другим
            // приложением или Xray завис на инициализации) — ждём готовности прокси.
            List<int> inboundPorts = ReadInboundPorts(config);
            if (inboundPorts.Count > 0 && !WaitForPorts(inboundPorts, process, 5000))
            {
                bool exited = false;
                try { exited = process.HasExited; } catch { }
                try
                {
                    if (!process.HasExited)
                    {
                        process.Kill();
                        process.WaitForExit(3000);
                    }
                }
                catch { }
                try { File.Delete(PidPath); } catch { }
                string tail = ReadTail(LogPath, 1500);
                string text = exited ? "Xray завершился при запуске." : "Xray не открыл локальный порт прокси.";
                return Error(exited ? "xray_exited" : "xray_start_failed", text + (tail.Length > 0 ? " " + tail : ""));
            }
            var extra = new Dictionary<string, object>();
            extra["running"] = true;
            extra["pid"] = process.Id;
            return Ok(extra);
        }
        finally
        {
            ReleaseXrayLock(xrayLock);
        }
    }

    private static readonly string UpdaterScript = string.Join("\r\n", new string[] {
        "param([int]$HostPid, [string]$Staging, [string]$Target, [string]$DataDir, [string]$Version)",
        "$ErrorActionPreference = 'SilentlyContinue'",
        "for ($i = 0; $i -lt 60; $i++) {",
        "  if (-not (Get-Process -Id $HostPid -ErrorAction SilentlyContinue)) { break }",
        "  Start-Sleep -Milliseconds 150",
        "}",
        "Start-Sleep -Milliseconds 300",
        "$pidFile = Join-Path $DataDir 'xray.pid'",
        "if (Test-Path $pidFile) {",
        "  $xpid = 0",
        "  $rawPid = Get-Content $pidFile -Raw",
        "  if ($rawPid) { [void][int]::TryParse($rawPid.Trim(), [ref]$xpid) }",
        "  if ($xpid -gt 0) {",
        "    $proc = Get-Process -Id $xpid -ErrorAction SilentlyContinue",
        "    if ($proc -and $proc.ProcessName -ieq 'xray') {",
        "      $expected = ''",
        "      $actual = ''",
        "      try { $expected = [IO.Path]::GetFullPath((Join-Path $Target 'xray\\xray.exe')) } catch { $expected = '' }",
        "      try { $actual = [IO.Path]::GetFullPath($proc.Path) } catch { $actual = '' }",
        "      if ($expected -and $actual -and $actual -ieq $expected) {",
        "        Stop-Process -Id $xpid -Force -ErrorAction SilentlyContinue",
        "      }",
        "    }",
        "  }",
        "}",
        "Start-Sleep -Milliseconds 700",
        "$ok = $false",
        "for ($attempt = 0; $attempt -lt 10 -and -not $ok; $attempt++) {",
        "  try {",
        "    Copy-Item -Path (Join-Path $Staging '*') -Destination $Target -Recurse -Force -ErrorAction Stop",
        "    $ok = $true",
        "  } catch {",
        "    Start-Sleep -Milliseconds 700",
        "  }",
        "}",
        "if ($ok) { Get-ChildItem -LiteralPath $Target -Recurse -File -ErrorAction SilentlyContinue | Unblock-File -ErrorAction SilentlyContinue }",
        "$at = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()",
        "$result = [ordered]@{ ok = $ok; version = $Version; at = $at }",
        "$json = $result | ConvertTo-Json -Compress",
        "[IO.File]::WriteAllText((Join-Path $DataDir 'update-result.json'), $json, (New-Object System.Text.UTF8Encoding($false)))",
        "if ($ok) { Remove-Item -Path $Staging -Recurse -Force }"
    });

    private static string ReadManifestVersion(string manifestPath)
    {
        try
        {
            string text = File.ReadAllText(manifestPath);
            Match match = Regex.Match(text, "\"version\"\\s*:\\s*\"([^\"]+)\"");
            return match.Success ? match.Groups[1].Value : "";
        }
        catch
        {
            return "";
        }
    }

    private static string HashFile(string path)
    {
        using (var sha = System.Security.Cryptography.SHA256.Create())
        using (FileStream stream = File.OpenRead(path))
        {
            byte[] hash = sha.ComputeHash(stream);
            var builder = new StringBuilder();
            for (int i = 0; i < hash.Length; i++) builder.Append(hash[i].ToString("x2"));
            return builder.ToString();
        }
    }

    private static string QuoteArg(string value)
    {
        if (value == null) value = "";
        // Обратная косая черта перед закрывающей кавычкой экранировала бы её в командной строке Windows.
        if (value.EndsWith("\\", StringComparison.Ordinal)) value += "\\";
        return "\"" + value + "\"";
    }

    private static void ExtractZipSafely(string zipPath, string stagingDir)
    {
        string root = Path.GetFullPath(stagingDir);
        if (!root.EndsWith(Path.DirectorySeparatorChar.ToString(), StringComparison.Ordinal)) root += Path.DirectorySeparatorChar;
        using (ZipArchive archive = ZipFile.OpenRead(zipPath))
        {
            if (archive.Entries.Count > MaxUpdateEntries)
            {
                throw new InvalidDataException("Слишком много файлов в архиве обновления.");
            }
            long total = 0;
            foreach (ZipArchiveEntry entry in archive.Entries)
            {
                string dest = Path.GetFullPath(Path.Combine(root, entry.FullName));
                if (!dest.StartsWith(root, StringComparison.OrdinalIgnoreCase))
                {
                    throw new InvalidDataException("Недопустимый путь в архиве обновления.");
                }
                bool isDirectory = entry.FullName.EndsWith("/", StringComparison.Ordinal) || entry.FullName.EndsWith("\\", StringComparison.Ordinal);
                if (isDirectory)
                {
                    Directory.CreateDirectory(dest);
                    continue;
                }
                string parent = Path.GetDirectoryName(dest);
                if (!string.IsNullOrEmpty(parent)) Directory.CreateDirectory(parent);
                using (Stream input = entry.Open())
                using (FileStream output = new FileStream(dest, FileMode.Create, FileAccess.Write, FileShare.None))
                {
                    byte[] buffer = new byte[65536];
                    int read;
                    while ((read = input.Read(buffer, 0, buffer.Length)) > 0)
                    {
                        total += read;
                        if (total > MaxUpdateUnpackedBytes)
                        {
                            throw new InvalidDataException("Архив обновления слишком большой после распаковки.");
                        }
                        output.Write(buffer, 0, read);
                    }
                }
            }
        }
    }

    private static Dictionary<string, object> UpdateClient(Dictionary<string, object> message)
    {
        string url = message.ContainsKey("url") ? (Convert.ToString(message["url"]) ?? "").Trim() : "";
        Uri uri;
        if (!Uri.TryCreate(url, UriKind.Absolute, out uri) || (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
        {
            return Error("update_url", "Некорректная ссылка обновления.");
        }
        string expectedHash = message.ContainsKey("sha256") ? (Convert.ToString(message["sha256"]) ?? "").Trim().ToLowerInvariant() : "";
        if (!Regex.IsMatch(expectedHash, "^[0-9a-f]{64}$"))
        {
            return Error("update_hash", "Не передана или некорректна контрольная сумма обновления.");
        }
        string projectRoot = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, ".."));
        string zipPath = Path.Combine(DataDir, "update.zip");
        string stagingDir = Path.Combine(DataDir, "update-staging");
        try
        {
            if (Directory.Exists(stagingDir)) Directory.Delete(stagingDir, true);
            Directory.CreateDirectory(stagingDir);
            try { File.Delete(zipPath); } catch { }

            byte[] archive = DownloadBytes(url, 300, 256 * 1024 * 1024);
            File.WriteAllBytes(zipPath, archive);
            string actual = HashFile(zipPath);
            if (!string.Equals(actual, expectedHash, StringComparison.OrdinalIgnoreCase))
            {
                try { File.Delete(zipPath); } catch { }
                return Error("update_hash", "Контрольная сумма обновления не совпадает.");
            }
            ExtractZipSafely(zipPath, stagingDir);
            try { File.Delete(zipPath); } catch { }

            string source = stagingDir;
            if (!File.Exists(Path.Combine(source, "extension", "manifest.json")))
            {
                string[] dirs = Directory.GetDirectories(stagingDir);
                source = "";
                foreach (string dir in dirs)
                {
                    if (File.Exists(Path.Combine(dir, "extension", "manifest.json"))) { source = dir; break; }
                }
                if (source.Length == 0) return Error("update_invalid", "В архиве обновления нет папки extension.");
            }
            string[] required = new string[] {
                Path.Combine(source, "extension", "manifest.json"),
                Path.Combine(source, "native", "SigilHostXrayHost.exe"),
                Path.Combine(source, "xray", "xray.exe")
            };
            foreach (string file in required)
            {
                if (!File.Exists(file)) return Error("update_invalid", "В архиве обновления не хватает файла: " + Path.GetFileName(file));
            }
            string version = ReadManifestVersion(Path.Combine(source, "extension", "manifest.json"));
            if (version.Length == 0) return Error("update_invalid", "Не удалось определить версию обновления.");
            if (!Regex.IsMatch(version, "^\\d+(\\.\\d+){1,3}$"))
            {
                return Error("update_invalid", "Некорректная версия в архиве обновления.");
            }

            string scriptPath = Path.Combine(DataDir, "apply-update.ps1");
            File.WriteAllText(scriptPath, UpdaterScript + "\r\n", new UTF8Encoding(true));
            int hostPid = Process.GetCurrentProcess().Id;
            string arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File " + QuoteArg(scriptPath) +
                " -HostPid " + hostPid +
                " -Staging " + QuoteArg(source) +
                " -Target " + QuoteArg(projectRoot) +
                " -DataDir " + QuoteArg(DataDir) +
                " -Version " + QuoteArg(version);
            var startInfo = new ProcessStartInfo();
            startInfo.FileName = "powershell.exe";
            startInfo.Arguments = arguments;
            startInfo.UseShellExecute = true;
            startInfo.WindowStyle = ProcessWindowStyle.Hidden;
            try
            {
                Process.Start(startInfo);
            }
            catch (Exception ex)
            {
                return Error("update_launch", "Не удалось запустить установку обновления: " + ex.Message);
            }

            var extra = new Dictionary<string, object>();
            extra["version"] = version;
            extra["scheduled"] = true;
            return Ok(extra);
        }
        catch (Exception ex)
        {
            try { if (File.Exists(zipPath)) File.Delete(zipPath); } catch { }
            return Error("update_failed", "Не удалось установить обновление: " + ex.Message);
        }
    }

    private static string ReadTail(string path, int maxChars)
    {
        try
        {
            if (!File.Exists(path)) return "";
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            using (var reader = new StreamReader(stream, Encoding.UTF8))
            {
                string text = reader.ReadToEnd().Trim();
                if (text.Length > maxChars) text = text.Substring(text.Length - maxChars);
                return text;
            }
        }
        catch
        {
            return "";
        }
    }
}
