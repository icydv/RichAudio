// Pure presentation math. This clock never writes preferences or touches audio.
using System;

namespace RichAudio.Settings.InGame
{
    public sealed class MonolithViewport
    {
        public readonly float Scale,X,Y;
        public MonolithViewport(int width,int height)
        {
            if(width<640||height<360||width>7680||height>4320)throw new ArgumentOutOfRangeException("width");
            Scale=Math.Min(width/1600f,height/1000f);X=(width-1600*Scale)/2;Y=(height-1000*Scale)/2;
        }
        public float PixelX(float x){return X+x*Scale;}
        public float PixelY(float y){return Y+y*Scale;}
        public float LogicalX(float x){return (x-X)/Scale;}
        public float LogicalY(float y){return (y-Y)/Scale;}
    }
    public static class MonolithGeometry
    {
        public const double SettledAt=1.4;
        public static double Clamp(double x){return Math.Max(0,Math.Min(1,x));}
        public static double Segment(double t,double start,double duration){return Clamp((t-start)/duration);}
        public static double OutCubic(double x){return 1-Math.Pow(1-Clamp(x),3);}
        public static double OutQuint(double x){return 1-Math.Pow(1-Clamp(x),5);}
        public static double InOutCubic(double x){x=Clamp(x);return x<.5?4*x*x*x:1-Math.Pow(-2*x+2,3)/2;}
        private static readonly double[,,] Source={{{38,103},{91,103},{59,176},{0,176}},{{126,57},{184,57},{129,176},{73,176}},{{226,0},{292,0},{215,176},{146,176}}};
        private static readonly double[,,] Destination={{{205,187},{656,187},{421,837},{205,837}},{{656,187},{1066,187},{831,837},{421,837}},{{1066,187},{1395,187},{1395,837},{831,837}}};
        public static double Morph(double time,int bar){return InOutCubic(Segment(time,.27+bar*.07,.70));}
        public static void Vertex(double time,int bar,int vertex,out float x,out float y)
        {
            double appear=OutCubic(Segment(time,bar*.065,.21)),p=Morph(time,bar);
            double sx=716+Source[bar,vertex,0]*.57,sy=459+Source[bar,vertex,1]*.57;
            x=(float)(sx+(Destination[bar,vertex,0]-sx)*p);
            double risen=559+(sy-559)*appear;y=(float)(risen+(Destination[bar,vertex,1]-risen)*p);
        }
    }
    public sealed class MonolithState
    {
        public readonly double Elapsed;
        public readonly bool Visible,FullyOpen,CapturesInput;
        public readonly float CursorX,CursorY;
        public readonly bool CursorVisible;
        internal MonolithState(double elapsed,bool open,bool capture,float cursorX=-1,float cursorY=-1,bool cursor=false)
        {Elapsed=elapsed;Visible=open;FullyOpen=open&&elapsed>=MonolithGeometry.SettledAt;CapturesInput=capture;CursorX=cursorX;CursorY=cursorY;CursorVisible=cursor;}
    }
    public sealed class MonolithOpening
    {
        private bool open,releasePending;private double started,last=-1;
        private void Time(double now){if(Double.IsNaN(now)||Double.IsInfinity(now)||now<0||now<last)throw new ArgumentOutOfRangeException("now");last=now;}
        public void SetOpen(bool value,double now)
        {Time(now);if(value==open)return;open=value;if(value){started=now;releasePending=false;}else releasePending=true;}
        public void ResetClosed(double now){Time(now);open=releasePending=false;started=now;}
        public MonolithState Sample(double now,bool closingInputsHeld=false)
        {Time(now);if(!open&&!closingInputsHeld)releasePending=false;return new MonolithState(open?Math.Min(2,(now-started)/1000):0,open,open||releasePending);}
        public static MenuFrame Present(MenuFrame frame,MonolithState state,float cursorX=-1,float cursorY=-1,bool cursor=false)
        {return new MenuFrame(frame,new MonolithState(state.Elapsed,state.Visible,state.CapturesInput,cursorX,cursorY,cursor));}
    }
}
