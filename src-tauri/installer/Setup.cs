using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Markup;
using System.Windows.Media.Animation;
using System.Windows.Media;

using System.Windows.Media.Imaging;
using Microsoft.Win32;
using Forms = System.Windows.Forms;

internal sealed class Wizard {
    Window ui;
    string folder;
    bool installed, busy, done, preview;
    string binary { get { return Path.Combine(folder,"hytpotchi.exe"); } }
    T Get<T>(string name) where T:class {return (T)ui.FindName(name);}
    TextBlock Text(string name){return Get<TextBlock>(name);}
    Button Btn(string name){return Get<Button>(name);}
    static Stream Asset(string name){return Assembly.GetExecutingAssembly().GetManifestResourceStream(name);}
    static BitmapImage ImageFrom(string name,int size=0){
        using(var stream=Asset(name)){
            var img=new BitmapImage();
            img.BeginInit();img.CacheOption=BitmapCacheOption.OnLoad;
            if(size>0)img.DecodePixelHeight=size;
            img.StreamSource=stream;img.EndInit();img.Freeze();return img;
        }
    }
    void Artwork(){
        Get<Image>("Scene").Source=ImageFrom("sakura",650);
        if(!SystemParameters.ClientAreaAnimation)return;
        var motion=new DoubleAnimation(-3,3,TimeSpan.FromSeconds(2)){AutoReverse=true,RepeatBehavior=RepeatBehavior.Forever};
        Get<Border>("Emblem").RenderTransform.BeginAnimation(TranslateTransform.YProperty,motion);
        var random=new Random(31);
        var canvas=Get<Canvas>("Petals");
        for(int i=0;i<20;i++){
            int x=random.Next(20,565);
            var petal=new System.Windows.Shapes.Ellipse{
                Width=random.Next(4,9),Height=3,Fill=Brushes.MistyRose,
                RenderTransform=new RotateTransform(random.Next(-60,45)),Opacity=.68
            };
            canvas.Children.Add(petal);
            double speed=5+random.NextDouble()*6;
            var fall=new DoubleAnimation(-10,245,TimeSpan.FromSeconds(speed)){
                BeginTime=TimeSpan.FromSeconds(-speed*random.NextDouble()),RepeatBehavior=RepeatBehavior.Forever
            };
            var drift=fall.Clone();
            drift.From=x;drift.To=x-86;
            petal.BeginAnimation(Canvas.TopProperty,fall);
            petal.BeginAnimation(Canvas.LeftProperty,drift);
        }
    }
    void Location(){
        var local=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        Text("Location").Text=folder.StartsWith(local+"\\",StringComparison.OrdinalIgnoreCase)?"%LocalAppData%"+folder.Substring(local.Length):folder;
        Text("Location").ToolTip=folder;
        Text("Alert").Text="";
        try{
            var drive=new DriveInfo(Path.GetPathRoot(folder));
            Text("Space").Text=String.Format("Свободно {0:0.#} ГБ",drive.AvailableFreeSpace/1073741824d);
        }catch(IOException){Text("Space").Text="";}
    }
    void Choose(){
        using(var dialog=new Forms.FolderBrowserDialog()){
            dialog.Description="Выберите папку. Для лаунчера будет создана вложенная папка Hytpotchi.";
            dialog.SelectedPath=Path.GetDirectoryName(folder);
            if(dialog.ShowDialog()!=Forms.DialogResult.OK)return;
            var path=dialog.SelectedPath;
            folder=String.Equals(Path.GetFileName(path),"Hytpotchi",StringComparison.OrdinalIgnoreCase)?path:Path.Combine(path,"Hytpotchi");
            Location();
        }
    }
    void Check(){
        if(Process.GetProcessesByName("hytpotchi").Length!=0)
            throw new Exception("Сначала выйдите из Hytpotchi через значок в трее.");
        if(!Path.IsPathRooted(folder)||folder.StartsWith(@"\\")||folder.Length>210||folder.IndexOf('"')>=0)
            throw new Exception("Выберите более короткий путь на локальном диске.");
        if(!installed && Directory.Exists(folder) && Directory.EnumerateFileSystemEntries(folder).Any())
            throw new Exception("Папка уже занята. Выберите другую папку.");
        if(new DriveInfo(Path.GetPathRoot(folder)).AvailableFreeSpace<120L*1024*1024)
            throw new Exception("Для установки требуется 120 МБ свободного места.");
        if(installed && File.Exists(binary)){
            var current=FileVersionInfo.GetVersionInfo(binary);
            if(new Version(current.FileMajorPart,current.FileMinorPart,current.FileBuildPart)>new Version(Build.Release))
                throw new Exception("У вас уже установлена более новая версия.");
        }
    }
    void Step(int percent,string message){
        Text("Stage").Text=message;
        Text("StepNumber").Text=percent==100?"Готово":(percent<43?"01":percent<84?"02":"03")+" / 03";
        Text("Summary").Text=Text("Location").Text;
        var fill=Get<Border>("Fill");
        double target=444*percent/100d;
        if(SystemParameters.ClientAreaAnimation)fill.BeginAnimation(FrameworkElement.WidthProperty,new DoubleAnimation(fill.Width,target,TimeSpan.FromMilliseconds(310)));
        else fill.Width=target;
    }
    async Task Run(){
        if(busy)return;
        if(done){
            if(!preview)try{ Process.Start(new ProcessStartInfo(binary){WorkingDirectory=folder}); }
            catch(Exception e){Text("Alert").Text=e.Message;return;}
            ui.Close();return;
        }
        try{
            if(!preview) Check();
            busy=true;
            Btn("Exit").IsEnabled=false;
            Btn("Next").Visibility=Visibility.Collapsed;
            Get<Border>("Options").Visibility=Visibility.Collapsed;
            Get<StackPanel>("Progress").Visibility=Visibility.Visible;
            Text("Heading").Text="УСТАНОВКА";
            Text("Intro").Text="Дождитесь окончания установки. Игровые миры и сборки останутся на месте.";
            Text("Alert").Text="";
            Step(12,"Подготавливаем файлы");
            var staging=Path.Combine(Path.GetTempPath(),"Hytpotchi-"+Guid.NewGuid().ToString("N"));
            var package=Path.Combine(staging,"Hytpotchi-setup.exe");
            try{
                if(preview)await Task.Delay(750);
                else await Task.Run(()=>{
                    Directory.CreateDirectory(staging);
                    using(var resource=Asset("package"))
                    using(var output=new FileStream(package,FileMode.CreateNew,FileAccess.Write))resource.CopyTo(output);
                });
                Step(43,"Устанавливаем лаунчер");
                bool shortcut=Get<CheckBox>("Shortcut").IsChecked==true;
                if(preview)await Task.Delay(1000);
                else await Task.Run(()=>{
                    var info=new ProcessStartInfo(package,"/S "+(installed?"/UPDATE ":shortcut?"":"/NS ")+"/D="+folder);
                    info.UseShellExecute=false;
                    info.WorkingDirectory=staging;
                    using(var installer=Process.Start(info)){
                        installer.WaitForExit();
                        if(installer.ExitCode!=0)throw new Exception("Установщик вернул код "+installer.ExitCode+". Проверьте папку и повторите.");
                    }
                });
                Step(84,"Проверяем установленную версию");
                if(preview)await Task.Delay(650);
                else if(!File.Exists(binary)||FileVersionInfo.GetVersionInfo(binary).ProductVersion!=Build.Release)
                    throw new Exception("Не удалось подтвердить установку версии "+Build.Release+".");
            }finally{
                if(!preview)try{File.Delete(package);Directory.Delete(staging);}catch(IOException){}catch(UnauthorizedAccessException){}
            }
            Step(100,preview?"Демонстрация завершена":"Hytpotchi  "+Build.Release+"  •  Установлен");
            done=true;
            Text("Heading").Text="ГОТОВО!";
            Text("Intro").Text=preview?"Это предпросмотр. Файлы на компьютере не изменились.":"Откройте лаунчер и выберите сборку на главной странице.";
            Text("Action").Text=preview?"Закрыть":"Запустить Hytpotchi";
        }catch(Exception e){
            Ready();
            Text("Alert").Text=e.Message;
        }finally{
            busy=false;Btn("Exit").IsEnabled=true;Btn("Next").Visibility=Visibility.Visible;
        }
    }
    void Ready(){
        Get<Border>("Options").Visibility=Visibility.Visible;
        Get<StackPanel>("Progress").Visibility=Visibility.Collapsed;
        Text("Heading").Text="HYTPOTCHI";
        Text("Intro").Text=preview?"Предпросмотр без установки на компьютер":installed?
            "Лаунчер уже установлен. Перед началом закройте игру и выйдите из Hytpotchi.":
            "Твои сборки и друзья в одном лаунчере";
        Text("Action").Text=preview?"Проверить оформление":!installed?"Установить":
            FileVersionInfo.GetVersionInfo(binary).ProductVersion==Build.Release?"Переустановить":"Обновить";
    }
    void Start(bool demo,bool smoke){
        preview=demo;
        using(var s=Asset("layout"))ui=(Window)XamlReader.Load(s);
        ui.Width=Math.Min(508,Math.Min(SystemParameters.WorkArea.Width-12,(SystemParameters.WorkArea.Height-12)*508/568));
        ui.Height=ui.Width*568/508;
        Get<Image>("Logo").Source=ImageFrom("logo");
        Text("Version").Text=(preview?"ДЕМО   ":"")+"v"+Build.Release+"    ·    Windows x64";
        Artwork();
        var fallback=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Hytpotchi");
        folder=preview?fallback:Registry.GetValue(@"HKEY_CURRENT_USER\Software\hytpotchi\Hytpotchi","",null) as string;
        if(String.IsNullOrWhiteSpace(folder)||!Path.IsPathRooted(folder)||!File.Exists(binary))folder=fallback;
        installed=!preview&&File.Exists(binary);
        if(installed){
            Btn("Browse").Visibility=Visibility.Collapsed;
            Get<CheckBox>("Shortcut").Visibility=Visibility.Collapsed;
            Text("Saved").Visibility=Visibility.Visible;
        }
        Location();Ready();
        Get<Grid>("Drag").MouseLeftButtonDown+=(s,e)=>ui.DragMove();
        Btn("Min").Click+=(s,e)=>ui.WindowState=WindowState.Minimized;
        Btn("Exit").Click+=(s,e)=>ui.Close();
        Btn("Browse").Click+=(s,e)=>Choose();
        Btn("Next").Click+=async(s,e)=>await Run();
        ui.Closing+=(s,e)=>e.Cancel=busy;
        if(smoke){
            using(var payload=Asset("package")){
                if(!Build.Preview && (payload==null || payload.ReadByte()!=77 || payload.ReadByte()!=90))
                    throw new InvalidDataException("Missing NSIS payload");
            }
            ui.ShowInTaskbar=false;
            ui.Opacity=0;
            ui.Loaded+=async(s,e)=>{
                await Run();
                if(!done)Environment.ExitCode=1;
                ui.Close();
            };
        }
        ui.ShowDialog();
    }
    [STAThread] static void Main(string[] args){
        bool smoke=args.Contains("--self-test");
        try{new Wizard().Start(smoke||args.Contains("--preview")||Build.Preview,smoke);}
        catch(Exception e){Environment.ExitCode=1;if(!smoke)MessageBox.Show(e.GetBaseException().Message,"Hytpotchi",MessageBoxButton.OK,MessageBoxImage.Error);}
    }
}
