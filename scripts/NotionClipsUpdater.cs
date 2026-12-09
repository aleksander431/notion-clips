using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Net.Http;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class NotionClipsUpdater
{
    private const string Title = "Вырезки в Notion";
    private const string ArchiveName = "notion-clips.zip";
    private const string Latest = "https://github.com/aleksander431/notion-clips/releases/latest/download/";
    private static readonly Regex EntryName = new Regex(
        @"\A(?:manifest\.json|[a-z0-9-]+\.(?:js|html|css)|icons/[a-z0-9-]+\.png)\z");

    [STAThread]
    private static int Main(string[] args)
    {
        bool quiet = Array.IndexOf(args, "--quiet") >= 0;
        string root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "NotionClips");
        string package = null;
        try
        {
            for (int i = 0; i < args.Length; i++)
            {
                switch (args[i])
                {
                    case "--quiet": break;
                    case "--install-root": root = args[++i]; break;
                    case "--package-directory": package = args[++i]; break;
                    default: throw new ArgumentException("Неизвестный параметр: " + args[i]);
                }
            }

            string message = Install(Path.GetFullPath(root), package);
            if (!quiet) MessageBox.Show(message, Title, MessageBoxButtons.OK, MessageBoxIcon.Information);
            return 0;
        }
        catch (Exception error)
        {
            if (quiet) Console.Error.WriteLine(error.Message);
            else MessageBox.Show("Не удалось обновить расширение.\n\n" + error.Message,
                Title, MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }
    }

    private static string Install(string root, string package)
    {
        string extension = Path.Combine(root, "Extension");
        string previous = Path.Combine(root, "Extension.previous");
        string work = Path.Combine(root, ".update-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        RequirePlainDirectory(root);

        using (File.Open(Path.Combine(root, "update.lock"), FileMode.OpenOrCreate, FileAccess.Write, FileShare.None))
        {
            RequirePlainDirectory(extension);
            RequirePlainDirectory(previous);
            if (Directory.Exists(previous) && !Directory.Exists(extension))
            {
                ReadVersion(previous);
                Directory.Move(previous, extension);
            }

            Directory.CreateDirectory(work);
            try
            {
                if (package == null)
                {
                    DownloadPackage(work);
                    package = work;
                }
                string archive = Path.Combine(package, ArchiveName);
                VerifyChecksum(archive);
                string stage = Path.Combine(work, "Extension");
                ExtractPackage(archive, stage);
                Version candidate = ReadVersion(stage);
                bool installed = Directory.Exists(extension);

                if (installed)
                {
                    Version current = ReadVersion(extension);
                    if (candidate <= current)
                        return "Уже установлена актуальная версия.\n\nПапка расширения:\n" + extension;

                    if (Directory.Exists(previous))
                    {
                        ReadVersion(previous);
                        Directory.Move(previous, Path.Combine(work, "OldBackup"));
                    }
                    Directory.Move(extension, previous);
                }

                try
                {
                    Directory.Move(stage, extension);
                }
                catch
                {
                    if (installed) Directory.Move(previous, extension);
                    throw;
                }

                string nextStep = installed
                    ? "Откройте edge://extensions и нажмите «Обновить» на карточке расширения."
                    : "Откройте edge://extensions, включите режим разработчика и выберите «Загрузить распакованное расширение».";
                return "Файлы расширения готовы.\n\n" + nextStep + "\n\nПапка расширения:\n" + extension;
            }
            finally
            {
                Directory.Delete(work, true);
            }
        }
    }

    private static void RequirePlainDirectory(string path)
    {
        if (File.Exists(path) || (Directory.Exists(path) &&
            (File.GetAttributes(path) & FileAttributes.ReparsePoint) != 0))
            throw new IOException("Ожидалась обычная папка: " + path);
    }

    private static void DownloadPackage(string directory)
    {
        using (var client = new HttpClient { Timeout = TimeSpan.FromSeconds(45), MaxResponseContentBufferSize = 10 * 1024 * 1024 })
        {
            client.DefaultRequestHeaders.UserAgent.ParseAdd("NotionClipsUpdater/1.0");
            foreach (string file in new[] { ArchiveName, ArchiveName + ".sha256" })
            {
                using (HttpResponseMessage response = client.GetAsync(Latest + file).GetAwaiter().GetResult())
                {
                    if (!response.IsSuccessStatusCode)
                        throw new IOException("GitHub не отдал " + file + " (HTTP " + (int)response.StatusCode +
                            "). Проверьте, завершилась ли сборка релиза.");
                    byte[] data = response.Content.ReadAsByteArrayAsync().GetAwaiter().GetResult();
                    File.WriteAllBytes(Path.Combine(directory, file), data);
                }
            }
        }
    }

    private static void VerifyChecksum(string archive)
    {
        Match expected = Regex.Match(File.ReadAllText(archive + ".sha256").Trim(),
            @"\A([a-fA-F0-9]{64})  notion-clips\.zip\z");
        using (var sha256 = SHA256.Create())
        using (var input = File.OpenRead(archive))
        {
            string actual = BitConverter.ToString(sha256.ComputeHash(input)).Replace("-", "");
            if (!expected.Success || !actual.Equals(expected.Groups[1].Value, StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException("Контрольная сумма SHA-256 не совпала. Скачайте релиз заново.");
        }
    }

    private static void ExtractPackage(string archive, string directory)
    {
        using (ZipArchive zip = ZipFile.OpenRead(archive))
        {
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long unpackedSize = 0;
            foreach (ZipArchiveEntry entry in zip.Entries)
            {
                if (!EntryName.IsMatch(entry.FullName) || !names.Add(entry.FullName))
                    throw new InvalidDataException("Недопустимый файл в архиве: " + entry.FullName);
                unpackedSize += entry.Length;
                if (unpackedSize > 10 * 1024 * 1024)
                    throw new InvalidDataException("После распаковки размер расширения превышает 10 МБ.");
            }
            if (!names.IsSupersetOf(new[] { "manifest.json", "background.js", "popup.html", "options.html", "style.css" }))
                throw new InvalidDataException("В архиве не хватает файлов расширения.");
            zip.ExtractToDirectory(directory);
        }
    }

    private static Version ReadVersion(string directory)
    {
        string manifest = File.ReadAllText(Path.Combine(directory, "manifest.json"), Encoding.UTF8);
        var data = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(manifest);
        if (!Title.Equals(data["name"] as string, StringComparison.Ordinal) || !Equals(data["manifest_version"], 3))
            throw new InvalidDataException("В этой папке ожидалось расширение «" + Title + "»: " + directory);

        string version = (string)data["version"];
        if (!Regex.IsMatch(version, @"\A(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){0,3}\z"))
            throw new InvalidDataException("Некорректная версия: " + version);
        string[] parts = version.Split('.');
        var numbers = new int[4];
        for (int i = 0; i < parts.Length; i++)
        {
            numbers[i] = int.Parse(parts[i]);
            if (numbers[i] > 65535) throw new InvalidDataException("Некорректная версия: " + version);
        }
        var parsed = new Version(numbers[0], numbers[1], numbers[2], numbers[3]);
        if (parsed == new Version(0, 0, 0, 0)) throw new InvalidDataException("Некорректная версия: " + version);
        return parsed;
    }
}
