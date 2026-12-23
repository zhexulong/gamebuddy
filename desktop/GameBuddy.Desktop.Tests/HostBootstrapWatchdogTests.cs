namespace GameBuddy.Desktop.Tests;

/// <summary>
/// The pre-acknowledgement silence watch is a deadline, not work that may be queued behind
/// unrelated work: a child that stops progressing must be bounded even when the shared thread pool
/// is saturated, and a frame that says the child is waiting for the player suspends the watch
/// until a later frame arms it again.
/// </summary>
public sealed class HostBootstrapWatchdogTests
{
    [Fact]
    public void The_silence_watch_cancels_when_no_frame_arrives_even_when_the_shared_thread_pool_is_fully_occupied()
    {
        ThreadPool.GetMinThreads(out var minWorker, out var minIo);
        ThreadPool.GetMaxThreads(out var maxWorker, out var maxIo);
        var poolThreads = Math.Max(1, ThreadPool.ThreadCount);
        var release = new ManualResetEventSlim(false);
        var started = new CountdownEvent(poolThreads);
        var finished = new CountdownEvent(poolThreads);
        var queued = 0;
        try
        {
            Assert.True(ThreadPool.SetMinThreads(1, 1));
            Assert.True(ThreadPool.SetMaxThreads(poolThreads, poolThreads));
            for (var index = 0; index < poolThreads; index++)
            {
                queued++;
                ThreadPool.QueueUserWorkItem(_ =>
                {
                    try
                    {
                        started.Signal();
                        release.Wait();
                    }
                    finally
                    {
                        finished.Signal();
                    }
                });
            }
            // Every existing worker either picks up a blocker or is already the thread running
            // this test; either way no spare worker remains for a thread-pool timer callback.
            started.Wait(TimeSpan.FromMilliseconds(500));

            using var cancellation = new CancellationTokenSource();
            using var watchdog = new HostBootstrapWatchdog(cancellation, TimeSpan.FromMilliseconds(200), TimeSpan.FromSeconds(30));

            Assert.True(
                cancellation.Token.WaitHandle.WaitOne(TimeSpan.FromMilliseconds(1_500)),
                "the silence watch waited on the shared thread pool instead of the silence deadline");
        }
        finally
        {
            release.Set();
            ThreadPool.SetMaxThreads(maxWorker, maxIo);
            ThreadPool.SetMinThreads(minWorker, minIo);
            // A blocker can enter after the watchdog assertion finishes when the pool was saturated;
            // wait every callback out before disposing the events it still touches.
            if (queued > 0 && !finished.Wait(TimeSpan.FromSeconds(10)))
                throw new InvalidOperationException("watchdog fixture workers did not finish");
            release.Dispose();
            started.Dispose();
            finished.Dispose();
        }
    }

    [Fact]
    public void A_player_wait_suspends_the_silence_watch_and_the_next_frame_arms_it_again()
    {
        using var cancellation = new CancellationTokenSource();
        using var watchdog = new HostBootstrapWatchdog(cancellation, TimeSpan.FromMilliseconds(250), TimeSpan.FromSeconds(30));

        watchdog.ObserveFrame(waitingForPlayerInput: true);
        Assert.False(cancellation.Token.WaitHandle.WaitOne(TimeSpan.FromMilliseconds(700)));

        watchdog.ObserveFrame(waitingForPlayerInput: false);
        Assert.True(cancellation.Token.WaitHandle.WaitOne(TimeSpan.FromSeconds(2)));
    }
}
