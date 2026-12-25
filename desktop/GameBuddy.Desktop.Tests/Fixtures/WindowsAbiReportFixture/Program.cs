var signal = Array.IndexOf(args, "--signal");
var report = signal >= 0 && args.Length > signal + 1 ? args[signal + 1] : null;
if (report is not null && Array.IndexOf(args, "--exit-after-report") > signal)
{
    File.WriteAllText(report, "member=false\n");
}
