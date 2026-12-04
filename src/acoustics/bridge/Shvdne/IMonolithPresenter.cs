using RichAudio.Settings.InGame;
using System.Runtime.CompilerServices;

[assembly:InternalsVisibleTo("RichAudio.Shvdne.Monolith")]

namespace RichAudio.Integration.Shvdne
{
    internal interface IMonolithPresenter
    {
        bool Ready { get; }
        bool TryGetViewport(out int width, out int height);
        bool Submit(MenuFrame frame, int width, int height, byte dimmerAlpha);
        void Hide();
        void Abort();
    }
}
