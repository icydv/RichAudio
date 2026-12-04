// Native Skia raster drawing, shared by the RPH adapter and offline preview.
// Draws real commands; no browser, reference screenshot or audio dependency.
using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using SkiaSharp;
using SkiaSharp.HarfBuzz;
using RichAudio.Settings.InGame;

namespace RichAudio.Settings.Monolith
{
    public sealed class MonolithRenderer:IDisposable
    {
        private readonly SKTypeface regular,bold,mono;
        private readonly SKShaper regularShaper,boldShaper,monoShaper;
        private readonly float regularTop,boldTop,monoTop;
        private readonly SKBitmap logo;
        private readonly SKPaint paint=new SKPaint{IsAntialias=true},textPaint=new SKPaint{IsAntialias=true,SubpixelText=true,LcdRenderText=false,HintingLevel=SKPaintHinting.NoHinting};
        private readonly SKPaint imagePaint=new SKPaint{IsAntialias=true,FilterQuality=SKFilterQuality.Low};
        private readonly SKPath[] shutters={new SKPath(),new SKPath(),new SKPath()};
        // Frozen Canvas uses a mask blur and a drop-shadow blur. Their Gaussian
        // variances add; the shadow paint alpha is also multiplied by the
        // drop-shadow color alpha. Match that result, not an API's blur label.
        private readonly SKMaskFilter panelBlur=SKMaskFilter.CreateBlur(SKBlurStyle.Normal,25*(float)Math.Sqrt(2));
        private readonly SKPaint mergePaint=new SKPaint();
        private SKBitmap pixels;private SKCanvas canvas;private Bitmap bitmap;
        private MonolithViewport viewport;
        private SKPicture face;private MenuFrame recorded,lastRendered;
        private SKImage settled;
        private readonly List<Slider> sliders=new List<Slider>();
        private double previousTime=-1;private float previousX=-1,previousY=-1;private bool previousCursor;
        private readonly Dictionary<string,SKPaint> texts=new Dictionary<string,SKPaint>();
        private sealed class Slider{internal DrawCommand Command;internal SKRect Clip;}
        public Bitmap Bitmap{get{return bitmap;}}
        public IntPtr Pixels{get{return pixels.GetPixels();}}
        public int Stride{get{return pixels.RowBytes;}}
        public MonolithRenderer()
        {
            regular=Font("NimbusSans-Regular.otf",out regularTop);bold=Font("NimbusSans-Bold.otf",out boldTop);mono=Font("UbuntuMono-R.ttf",out monoTop);
            regularShaper=new SKShaper(regular);boldShaper=new SKShaper(bold);monoShaper=new SKShaper(mono);
            using(var stream=Resource("logo-light.png"))logo=SKBitmap.Decode(stream);
            if(logo==null)throw new InvalidDataException("Monolith identity could not be decoded");
        }
        private static Stream Resource(string name)
        {return File.OpenRead(Path.Combine(MonolithDependencies.AssetDirectory,name=="logo-light.png"?name:Path.Combine("fonts",name)));}
        private static int U16(byte[] data,int at){return data[at]*256+data[at+1];}
        private static int I16(byte[] data,int at){int value=U16(data,at);return value>=32768?value-65536:value;}
        private static int U32(byte[] data,int at){return (data[at]<<24)|(data[at+1]<<16)|(data[at+2]<<8)|data[at+3];}
        private static SKTypeface Font(string name,out float top)
        {
            using(var s=Resource(name))using(var bytes=new MemoryStream()){
                s.CopyTo(bytes);byte[] data=bytes.ToArray();int units=0,ascent=0,position=0,thickness=0;
                for(int i=0;i<U16(data,4);i++){int at=12+i*16,offset=U32(data,at+8);string tag=System.Text.Encoding.ASCII.GetString(data,at,4);
                    if(tag=="head")units=U16(data,offset+18);else if(tag=="hhea")ascent=I16(data,offset+4);else if(tag=="post"){position=I16(data,offset+8);thickness=I16(data,offset+10);}}
                if(units==0||ascent==0)throw new InvalidDataException("Monolith font metrics missing");
                // Canvas's top baseline is hhea ascent minus underline offset
                // and thickness. Read SFNT tables to avoid DirectWrite's larger
                // Windows clipping ascent, which shifts Nimbus by 16.608 at 48.
                top=(ascent+position-thickness)/(float)units;
                bytes.Position=0;var f=SKTypeface.FromStream(bytes);if(f==null)throw new InvalidDataException("Exact Monolith font unavailable: "+name);return f;
            }
        }
        private static SKColor Color(int argb){return new SKColor((uint)argb);}
        private SKPaint Fill(SKColor color){paint.Color=color;paint.Style=SKPaintStyle.Fill;paint.Shader=null;paint.MaskFilter=null;paint.StrokeWidth=1;paint.StrokeCap=SKStrokeCap.Butt;paint.StrokeJoin=SKStrokeJoin.Miter;return paint;}
        private void Round(SKCanvas c,float x,float y,float w,float h,float radius,SKColor color,bool outline=false,float thickness=1)
        {var p=Fill(color);p.Style=outline?SKPaintStyle.Stroke:SKPaintStyle.Fill;p.StrokeWidth=thickness;c.DrawRoundRect(new SKRect(x,y,x+w,y+h),Math.Min(radius,Math.Min(w,h)/2),Math.Min(radius,Math.Min(w,h)/2),p);}
        private void Line(SKCanvas c,float x,float y,float dx,float dy,SKColor color,float width=1)
        {var p=Fill(color);p.StrokeWidth=width;c.DrawLine(x,y,x+dx,y+dy,p);}
        private SKPaint TextPaint(DrawCommand command)
        {
            string key=command.FontFace+"/"+command.FontSize+"/"+command.Bold;
            SKPaint result;if(!texts.TryGetValue(key,out result)){
                result=new SKPaint{IsAntialias=true,SubpixelText=true,LcdRenderText=false,HintingLevel=SKPaintHinting.NoHinting,
                    Typeface=command.FontFace=="Mono"?mono:command.Bold?bold:regular,TextSize=command.FontSize};texts.Add(key,result);}
            result.Color=Color(command.Argb);return result;
        }
        private void Text(SKCanvas c,DrawCommand command)
        {
            var p=TextPaint(command);
            var shaper=command.FontFace=="Mono"?monoShaper:command.Bold?boldShaper:regularShaper;
            // Canvas top baseline uses the em box. Nimbus's typographic ascent
            // is smaller than its ink ascent; subtracting ink bounds clips tops.
            // This is the same em-box offset used by the frozen Skia Canvas.
            float baseline=command.Y+command.FontSize*(command.FontFace=="Mono"?monoTop:command.Bold?boldTop:regularTop);
            float x=command.X;
            if(command.Width>0&&command.Height>0)
            {
                string remaining=command.Text;int count=Math.Max(1,(int)(command.Height/(command.FontSize+4)));
                for(int line=0;line<count&&remaining.Length>0;line++){
                    int take=(int)p.BreakText(remaining,command.Width);if(take<1)take=1;
                    if(take<remaining.Length){int space=remaining.LastIndexOf(' ',take-1,take);if(space>0)take=space;}
                    string part=remaining.Substring(0,take).Trim();remaining=remaining.Substring(take).TrimStart();
                    if(line==count-1&&remaining.Length>0){while(part.Length>0&&p.MeasureText(part+"...")>command.Width)part=part.Substring(0,part.Length-1);part+="...";}
                    c.DrawShapedText(shaper,part,x,baseline+line*(command.FontSize+4),p);
                }return;
            }
            if(command.Tracking!=0)
            {
                float width=-command.Tracking;foreach(char ch in command.Text)width+=p.MeasureText(ch.ToString())+command.Tracking;
                if(command.Align=="right")x-=width;else if(command.Align=="center")x-=width/2;
                foreach(char ch in command.Text){string s=ch.ToString();c.DrawText(s,x,baseline,p);x+=p.MeasureText(s)+command.Tracking;}
            }
            else
            {float width=shaper.Shape(command.Text,p).Width;if(command.Align=="right")x-=width;else if(command.Align=="center")x-=width/2;c.DrawShapedText(shaper,command.Text,x,baseline,p);}
        }
        private void Icon(SKCanvas c,DrawCommand cmd)
        {
            c.Save();c.Translate(cmd.X,cmd.Y);c.Scale(cmd.Width/24,cmd.Height/24);
            var p=Fill(Color(cmd.Argb));p.Style=SKPaintStyle.Stroke;p.StrokeWidth=1.5f;p.StrokeCap=SKStrokeCap.Round;p.StrokeJoin=SKStrokeJoin.Round;
            using(var path=new SKPath()){
                if(cmd.Text=="chevron"){path.MoveTo(9,6);path.LineTo(15,12);path.LineTo(9,18);}
                else if(cmd.Text=="check"){path.MoveTo(5,12);path.LineTo(10,17);path.LineTo(20,6);}
                else if(cmd.Text=="headphones"){
                    path.MoveTo(4,13);path.LineTo(4,10);path.CubicTo(4,0,20,0,20,10);path.LineTo(20,13);
                    c.DrawPath(path,p);path.Reset();path.AddRoundRect(new SKRect(3,11,7,20),2,2);path.AddRoundRect(new SKRect(17,11,21,20),2,2);
                }
                c.DrawPath(path,p);
            }c.Restore();
        }
        private void LogoProgress(SKCanvas c,DrawCommand command)
        {
            var bounds=new SKRect(command.X,command.Y,command.X+command.Width,command.Y+command.Height);
            const byte inactiveAlpha=64, filledAlpha=210, indeterminateCrest=158;
            double? progress=command.Progress;
            if(progress.HasValue && !(progress.Value>=0 && progress.Value<=1))progress=null;
            double fraction=progress.GetValueOrDefault();
            bool timed=!command.ReducedMotion && command.AnimationSeconds>=0 && !Double.IsInfinity(command.AnimationSeconds);
            if(fraction>=1){c.DrawBitmap(logo,bounds,imagePaint);return;}

            float lift=timed && fraction>0?Math.Min(12,bounds.Height*.14f):0;
            c.SaveLayer(new SKRect(bounds.Left,bounds.Top-lift,bounds.Right,bounds.Bottom),null);
            c.DrawBitmap(logo,bounds,imagePaint);
            if(!progress.HasValue)
            {
                MaskLogoBand(c,bounds,bounds,inactiveAlpha,timed?indeterminateCrest:inactiveAlpha,command.AnimationSeconds);
            }
            else
            {
                // The unfilled ink is stationary. Every lifted slice is
                // confined to the measured width, including the last slice.
                float edge=bounds.Left+bounds.Width*(float)fraction;
                MaskLogoBand(c,bounds,new SKRect(edge,bounds.Top,bounds.Right,bounds.Bottom),inactiveAlpha,inactiveAlpha,0);
                if(lift>0)
                {
                    MaskLogoBand(c,bounds,new SKRect(bounds.Left,bounds.Top,edge,bounds.Bottom),filledAlpha,filledAlpha,0);
                    LiftLogoSlices(c,bounds,edge,lift,filledAlpha,command.AnimationSeconds);
                }
            }
            c.Restore();
        }
        private static float LogoWaveCenter(SKRect bounds,float radius,double seconds)
        {
            const double period=1.65;
            return bounds.Left-radius+(bounds.Width+2*radius)*(float)((seconds%period)/period);
        }
        private void LiftLogoSlices(SKCanvas c,SKRect bounds,float edge,float maximumLift,byte baseline,double seconds)
        {
            const int slices=20;
            float radius=bounds.Width*.15f, center=LogoWaveCenter(bounds,radius,seconds);
            using(var erase=new SKPaint{BlendMode=SKBlendMode.Clear})
            using(var ink=new SKPaint{IsAntialias=true,FilterQuality=SKFilterQuality.Low})
            {
                float left=bounds.Left;
                for(int i=1;i<=slices && left<edge;i++)
                {
                    float right=Math.Min(edge,bounds.Left+bounds.Width*i/slices);
                    float distance=Math.Abs((left+right)*.5f-center);
                    if(distance<radius)
                    {
                        double strength=(1+Math.Cos(Math.PI*distance/radius))*.5;
                        float lift=maximumLift*(float)strength;
                        ink.Color=SKColors.White.WithAlpha((byte)Math.Round(baseline+(255-baseline)*strength));
                        var slice=new SKRect(left,bounds.Top-lift,right,bounds.Bottom);
                        c.Save();
                        c.ClipRect(slice);
                        c.DrawRect(slice,erase);
                        c.DrawBitmap(logo,new SKRect(bounds.Left,bounds.Top-lift,bounds.Right,bounds.Bottom-lift),ink);
                        c.Restore();
                    }
                    left=right;
                }
            }
        }
        private static void MaskLogoBand(SKCanvas c,SKRect bounds,SKRect band,byte floor,byte crest,double seconds)
        {
            if(band.Width<=0||band.Height<=0)return;
            var low=SKColors.White.WithAlpha(floor);
            if(floor==crest)
            {
                using(var mask=new SKPaint{Color=low,BlendMode=SKBlendMode.DstIn})c.DrawRect(band,mask);
            }
            else
            {
                float radius=bounds.Width*.15f;
                float center=LogoWaveCenter(bounds,radius,seconds);
                var middle=SKColors.White.WithAlpha((byte)((floor+crest)/2));
                var high=SKColors.White.WithAlpha(crest);
                using(var wave=SKShader.CreateLinearGradient(new SKPoint(center-radius,0),new SKPoint(center+radius,0),
                    new[]{low,middle,high,middle,low},new[]{0f,.27f,.5f,.73f,1f},SKShaderTileMode.Clamp))
                using(var mask=new SKPaint{Shader=wave,BlendMode=SKBlendMode.DstIn})c.DrawRect(band,mask);
            }
        }
        private void Record(MenuFrame frame)
        {
            if(recorded!=null&&Object.ReferenceEquals(recorded.Commands,frame.Commands))return;
            if(face!=null)face.Dispose();if(settled!=null){settled.Dispose();settled=null;}sliders.Clear();
            using(var recorder=new SKPictureRecorder())
            {
                var c=recorder.BeginRecording(new SKRect(0,0,1600,1000));SKRect clip=new SKRect(0,0,1600,1000);
                foreach(var cmd in frame.Commands)
                {
                    var color=Color(cmd.Argb);
                    switch(cmd.Kind)
                    {
                        case DrawCommandKind.Rectangle:c.DrawRect(cmd.X,cmd.Y,cmd.Width,cmd.Height,Fill(color));break;
                        case DrawCommandKind.RoundedRectangle:Round(c,cmd.X,cmd.Y,cmd.Width,cmd.Height,cmd.Radius,color);break;
                        case DrawCommandKind.Outline:Round(c,cmd.X,cmd.Y,cmd.Width,cmd.Height,cmd.Radius,color,true);break;
                        case DrawCommandKind.Line:Line(c,cmd.X,cmd.Y,cmd.Width,cmd.Height,color,cmd.Value>0?cmd.Value:1);break;
                        case DrawCommandKind.Circle:c.DrawCircle(cmd.X,cmd.Y,cmd.Width,Fill(color));break;
                        case DrawCommandKind.Text:Text(c,cmd);break;
                        case DrawCommandKind.Logo:c.DrawBitmap(logo,new SKRect(cmd.X,cmd.Y,cmd.X+cmd.Width,cmd.Y+cmd.Height),imagePaint);break;
                        case DrawCommandKind.LogoProgress:LogoProgress(c,cmd);break;
                        case DrawCommandKind.Icon:Icon(c,cmd);break;
                        case DrawCommandKind.Clip:c.Save();clip=new SKRect(cmd.X,cmd.Y,cmd.X+cmd.Width,cmd.Y+cmd.Height);c.ClipRect(clip);break;
                        case DrawCommandKind.Restore:c.Restore();clip=new SKRect(0,0,1600,1000);break;
                        case DrawCommandKind.Slider:
                            Round(c,cmd.X,cmd.Y,cmd.Width,3,1.5f,new SKColor(0xFF3D484B));sliders.Add(new Slider{Command=cmd,Clip=clip});break;
                        case DrawCommandKind.Surface:
                            Round(c,205,187,1190,650,6,new SKColor(0xFF141B20));
                            using(var gradient=SKShader.CreateLinearGradient(new SKPoint(205,187),new SKPoint(1395,837),new[]{new SKColorF(1,1,1,.025f),new SKColorF(1,1,1,0)},null,null,SKShaderTileMode.Clamp))
                            {var p=Fill(SKColors.White);p.Shader=gradient;c.DrawRoundRect(new SKRect(205,187,1395,837),6,6,p);p.Shader=null;}break;
                    }
                }
                face=recorder.EndRecording();
            }
            recorded=frame;
        }
        private void DrawFace(SKCanvas c,double t)
        {
            c.DrawPicture(face);double sp=MonolithGeometry.OutQuint(MonolithGeometry.Segment(t,.84,.48));
            foreach(var slider in sliders){var cmd=slider.Command;c.Save();c.ClipRect(slider.Clip);float end=cmd.X+cmd.Width*cmd.Value*(float)sp;
                Round(c,cmd.X,cmd.Y,Math.Max(2,end-cmd.X),3,1.5f,new SKColor(0xFFD9DFD1));Round(c,end-3,cmd.Y-9,6,21,1,new SKColor(0xFFF0EEE6));c.Restore();}
        }
        private void PanelShadow(SKCanvas c,float alpha)
        {
            mergePaint.Color=SKColors.White.WithAlpha((byte)Math.Round(alpha*255));c.SaveLayer(mergePaint);
            var p=Fill(new SKColor(0,0,0,(byte)Math.Round(107d*107/255)));p.MaskFilter=panelBlur;c.DrawRoundRect(new SKRect(205,207,1395,857),6,6,p);p.MaskFilter=null;
            Round(c,205,187,1190,650,6,new SKColor(0xFF141B20));c.Restore();
        }
        private void Opening(SKCanvas c,double t)
        {
            if(t>=MonolithGeometry.SettledAt){PanelShadow(c,1);DrawFace(c,t);Round(c,205.5f,187.5f,1189,649,6,new SKColor(0xFF414B4E),true);return;}
            double merge=MonolithGeometry.InOutCubic(MonolithGeometry.Segment(t,1.10,.25));if(merge>0)PanelShadow(c,(float)merge);
            for(int i=0;i<3;i++)
            {
                if(MonolithGeometry.OutCubic(MonolithGeometry.Segment(t,i*.065,.21))<=0)continue;
                double progress=MonolithGeometry.Morph(t,i);float p=(float)progress;var path=shutters[i];path.Reset();
                for(int j=0;j<4;j++){float x,y;MonolithGeometry.Vertex(t,i,j,out x,out y);if(j==0)path.MoveTo(x,y);else path.LineTo(x,y);}path.Close();
                c.Save();c.Translate(0,10*p);
                if(p>0){double a=Math.Round(.45*(1-merge)*255)/255;
                    using(var blur=SKMaskFilter.CreateBlur(SKBlurStyle.Normal,15*p*(float)Math.Sqrt(2))){var shadow=Fill(new SKColor(0,0,0,(byte)Math.Round(a*a*255)));shadow.MaskFilter=blur;c.DrawPath(path,shadow);shadow.MaskFilter=null;}}
                else c.DrawPath(path,Fill(new SKColor(0,0,0,(byte)Math.Round(.45*(1-merge)*255))));c.Restore();
                c.DrawPath(path,Fill(new SKColor(0xFF141B20)));
                c.Save();c.ClipPath(path,SKClipOperation.Intersect,true);DrawFace(c,t);
                double coating=(1-MonolithGeometry.OutCubic(MonolithGeometry.Segment(progress,.04,.62)))*.98;
                c.DrawRect(105,87,1390,850,Fill(new SKColor(242,239,229,(byte)Math.Round(coating*255))));
                if(progress>.07&&progress<.98){float gx=800+595*p;
                    using(var highlight=SKShader.CreateLinearGradient(new SKPoint(gx-130,0),new SKPoint(gx+20,0),new[]{new SKColor(255,255,255,0),new SKColor(255,255,255,18),new SKColor(255,255,255,0)},new[]{0f,.8f,1f},SKShaderTileMode.Clamp))
                    {var shine=Fill(SKColors.White);shine.Shader=highlight;c.DrawRect(205,187,1190,650,shine);shine.Shader=null;}}
                c.Restore();var edge=Fill(new SKColor(239,237,226,(byte)Math.Round((.45*(1-progress)+.08)*(1-merge)*255)));edge.Style=SKPaintStyle.Stroke;c.DrawPath(path,edge);
            }
            if(t>1.11)Round(c,205.5f,187.5f,1189,649,6,new SKColor(65,75,78,(byte)Math.Round(MonolithGeometry.OutQuint(MonolithGeometry.Segment(t,1.11,.26))*255)),true);
        }
        public void Draw(MenuFrame frame)
        {
            if(frame==null||!frame.Monolith)throw new ArgumentException("Monolith drawing frame required");
            var motion=frame.Motion;double time=motion==null?1.4:Math.Min(1.4,motion.Elapsed);float cx=motion==null?-1:motion.CursorX,cy=motion==null?-1:motion.CursorY;
            bool cursor=motion!=null&&motion.FullyOpen&&motion.CursorVisible;
            if(bitmap==null||bitmap.Width!=frame.Width||bitmap.Height!=frame.Height)
            {
                if(bitmap!=null)bitmap.Dispose();if(canvas!=null)canvas.Dispose();if(pixels!=null)pixels.Dispose();
                if(settled!=null){settled.Dispose();settled=null;}
                pixels=new SKBitmap(new SKImageInfo(frame.Width,frame.Height,SKColorType.Bgra8888,SKAlphaType.Premul));canvas=new SKCanvas(pixels);
                bitmap=new Bitmap(frame.Width,frame.Height,pixels.RowBytes,PixelFormat.Format32bppPArgb,pixels.GetPixels());lastRendered=null;
                viewport=new MonolithViewport(frame.Width,frame.Height);
            }
            if(lastRendered!=null&&Object.ReferenceEquals(lastRendered.Commands,frame.Commands)&&time==previousTime&&cx==previousX&&cy==previousY&&cursor==previousCursor)return;
            Record(frame);canvas.Clear(SKColors.Transparent);var view=viewport;
            if(time>=1.4&&settled!=null)canvas.DrawImage(settled,0,0);
            else{
                canvas.Save();canvas.Translate(view.X,view.Y);canvas.Scale(view.Scale);Opening(canvas,time);canvas.Restore();
                // SKImage snapshots a mutable raster bitmap. Cursor movement
                // reuses this still face instead of repeating blur/text work.
                if(time>=1.4)settled=SKImage.FromBitmap(pixels);
            }
            canvas.Save();canvas.Translate(view.X,view.Y);canvas.Scale(view.Scale);
            if(cursor){float x=view.LogicalX(cx),y=view.LogicalY(cy);if(x>=205&&x<=1395&&y>=187&&y<=837){using(var path=new SKPath()){path.MoveTo(x,y);path.LineTo(x,y+19);path.LineTo(x+5,y+15);path.LineTo(x+9,y+23);path.LineTo(x+12,y+21);path.LineTo(x+8,y+14);path.LineTo(x+16,y+14);path.Close();var p=Fill(new SKColor(0xFFF0EEE6));canvas.DrawPath(path,p);p.Color=new SKColor(0xFF202A2C);p.Style=SKPaintStyle.Stroke;p.StrokeWidth=1;canvas.DrawPath(path,p);}}}
            canvas.Restore();canvas.Flush();lastRendered=frame;previousTime=time;previousX=cx;previousY=cy;previousCursor=cursor;
        }
        public void Save(string path){bitmap.Save(path,ImageFormat.Png);}
        public void Dispose()
        {
            if(bitmap!=null)bitmap.Dispose();if(canvas!=null)canvas.Dispose();if(pixels!=null)pixels.Dispose();if(face!=null)face.Dispose();if(settled!=null)settled.Dispose();
            foreach(var item in texts.Values)item.Dispose();texts.Clear();foreach(var path in shutters)path.Dispose();
            paint.Dispose();textPaint.Dispose();imagePaint.Dispose();panelBlur.Dispose();mergePaint.Dispose();logo.Dispose();regularShaper.Dispose();boldShaper.Dispose();monoShaper.Dispose();regular.Dispose();bold.Dispose();mono.Dispose();
        }
    }
    // Lock-free callback lifetime. Unload retires the root reference; the last
    // in-flight callback releases native resources after DrawTexture returns.
    public sealed class MonolithRenderLease
    {
        private int references=1,busy;
        public readonly MonolithRenderer Renderer=new MonolithRenderer();
        public bool TryAcquire(){int current;do{current=System.Threading.Volatile.Read(ref references);if(current<=0)return false;}while(System.Threading.Interlocked.CompareExchange(ref references,current+1,current)!=current);return true;}
        public bool TryBeginFrame(){return System.Threading.Interlocked.CompareExchange(ref busy,1,0)==0;}
        public void EndFrame(){System.Threading.Volatile.Write(ref busy,0);}
        public void Release(){if(System.Threading.Interlocked.Decrement(ref references)==0)Renderer.Dispose();}
    }
}
