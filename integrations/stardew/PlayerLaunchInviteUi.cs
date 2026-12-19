using Microsoft.Xna.Framework;
using Microsoft.Xna.Framework.Graphics;
using StardewModdingAPI;
using StardewModdingAPI.Events;
using StardewValley;
using StardewValley.Menus;

namespace GameBuddy.Stardew;

public sealed partial class ModEntry
{
    private const int PlayerLaunchInviteInset = 16;
    private const int PlayerLaunchInviteHorizontalPadding = 14;
    private const int PlayerLaunchInviteVerticalPadding = 8;
    private const int PlayerLaunchInviteMinimumHeight = 44;

    private string PlayerLaunchInviteButtonLabel()
    {
        if (this.playerLaunchInviteBusy)
            return "正在连接伙伴…";
        return this.playerLaunchedHostingArmed ? "让伙伴退下" : "邀请伙伴";
    }

    private bool PlayerLaunchInviteButtonVisible(bool activeMenuOverlay)
    {
        if (!this.PlayerLaunchInviteAvailable() || !Context.IsWorldReady || Game1.eventUp || Game1.isFestival())
            return false;
        return activeMenuOverlay
            ? Game1.activeClickableMenu is GameMenu
            : Game1.activeClickableMenu is null;
    }

    private Rectangle PlayerLaunchInviteButtonBounds()
    {
        string label = this.PlayerLaunchInviteButtonLabel();
        Vector2 text = Game1.smallFont.MeasureString(label);
        Rectangle safe = Game1.graphics.GraphicsDevice.Viewport.TitleSafeArea;
        int width = Math.Max(120, (int)Math.Ceiling(text.X) + PlayerLaunchInviteHorizontalPadding * 2);
        int height = Math.Max(PlayerLaunchInviteMinimumHeight, (int)Math.Ceiling(text.Y) + PlayerLaunchInviteVerticalPadding * 2);
        return new Rectangle(safe.Left + PlayerLaunchInviteInset, safe.Top + PlayerLaunchInviteInset, width, height);
    }

    private void DrawPlayerLaunchInviteButton(SpriteBatch batch, bool activeMenuOverlay)
    {
        if (!this.PlayerLaunchInviteButtonVisible(activeMenuOverlay))
            return;
        try
        {
            Rectangle bounds = this.PlayerLaunchInviteButtonBounds();
            IClickableMenu.drawTextureBox(
                batch,
                Game1.menuTexture,
                new Rectangle(0, 256, 60, 60),
                bounds.X,
                bounds.Y,
                bounds.Width,
                bounds.Height,
                Color.White,
                1f,
                false);
            string label = this.PlayerLaunchInviteButtonLabel();
            Vector2 text = Game1.smallFont.MeasureString(label);
            Utility.drawTextWithShadow(
                batch,
                label,
                Game1.smallFont,
                new Vector2(
                    bounds.X + (bounds.Width - text.X) / 2f,
                    bounds.Y + (bounds.Height - text.Y) / 2f),
                Game1.textColor);
        }
        catch (Exception exception)
        {
            this.Monitor.Log($"GameBuddy player-launch invite button draw failed: {exception.GetType().Name}.", LogLevel.Error);
        }
    }

    private void OnRenderedActiveMenu(object? sender, RenderedActiveMenuEventArgs e)
    {
        this.DrawPlayerLaunchInviteButton(e.SpriteBatch, activeMenuOverlay: true);
    }

    private bool TryHandlePlayerLaunchInviteClick(ButtonPressedEventArgs e)
    {
        if (e.Button != SButton.MouseLeft || !Context.IsWorldReady)
            return false;
        Vector2 cursor = e.Cursor.GetScaledScreenPixels();
        bool activeMenuOverlay = Game1.activeClickableMenu is GameMenu;
        if (!this.PlayerLaunchInviteButtonVisible(activeMenuOverlay))
            return false;
        Rectangle bounds = this.PlayerLaunchInviteButtonBounds();
        if (!bounds.Contains((int)cursor.X, (int)cursor.Y))
            return false;
        this.Helper.Input.Suppress(SButton.MouseLeft);
        this.ActivatePlayerLaunchInviteButton(activeMenuOverlay);
        return true;
    }

    private bool TryActivatePlayerLaunchInviteButtonAt(Vector2 cursor)
    {
        bool activeMenuOverlay = Game1.activeClickableMenu is GameMenu;
        if (!this.PlayerLaunchInviteButtonVisible(activeMenuOverlay))
            return false;
        Rectangle bounds = this.PlayerLaunchInviteButtonBounds();
        if (!bounds.Contains((int)cursor.X, (int)cursor.Y))
            return false;
        this.ActivatePlayerLaunchInviteButton(activeMenuOverlay);
        return true;
    }

    private void ActivatePlayerLaunchInviteButton(bool activeMenuOverlay)
    {
        if (this.playerLaunchInviteBusy)
            return;
        if (this.playerLaunchedHostingArmed)
        {
            if (activeMenuOverlay)
                Game1.exitActiveMenu();
            this.ShowPlayerLaunchDisarmQuestion();
            return;
        }
        if (activeMenuOverlay)
            Game1.exitActiveMenu();
        this.BeginPlayerLaunchInviteProbe();
    }
}
