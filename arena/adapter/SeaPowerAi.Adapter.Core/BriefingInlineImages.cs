using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;

namespace SeaPowerAi.Adapter.Core;

/// <summary>
/// Extracts substantive inline briefing image references from XAML text panes and stages
/// bounded copies into the bridge discovery directory alongside briefing.xml.
/// </summary>
public static class BriefingInlineImages
{
    public const int MaxImages=4;
    public const int MaxImageBytes=3*1024*1024;
    public const int MaxTotalBytes=6*1024*1024;
    public const string ManifestFileName="briefing-images";
    public const string AssetsDirectoryName="briefing-assets";

    private static readonly string[] SupportedExtensions={".png",".jpg",".jpeg",".webp"};
    private static readonly Regex XmlCommentRegex=new Regex(@"<!--[\s\S]*?-->",RegexOptions.Compiled);
    private static readonly Regex ImageTagRegex=new Regex(@"<Image\b([^>]*)(?:/>|>)",RegexOptions.Compiled|RegexOptions.IgnoreCase);
    private static readonly Regex SourceAttrRegex=new Regex(@"\bSource\s*=\s*""([^""]*)""",RegexOptions.Compiled|RegexOptions.IgnoreCase);
    private static readonly Regex AssetKeyRegex=new Regex(@"\bAssets\s*\[\s*([^\]]+?)\s*\]",RegexOptions.Compiled);
    private static readonly Regex SafeKeyRegex=new Regex(@"^[A-Za-z0-9._ -]{1,128}$",RegexOptions.Compiled);
    private static readonly Regex DecorativeKeyRegex=new Regex(@"(?:^ts_banner(?:_|$)|(?:print_grain|paper_wear|paper_finish)$)",RegexOptions.Compiled|RegexOptions.IgnoreCase);
    private static readonly Regex NonInteractiveRegex=new Regex(@"\bIsHitTestVisible\s*=\s*""false""",RegexOptions.Compiled|RegexOptions.IgnoreCase);
    private static readonly Regex HiddenVisibilityRegex=new Regex(@"\bVisibility\s*=\s*""(?:Collapsed|Hidden)""",RegexOptions.Compiled|RegexOptions.IgnoreCase);
    private static readonly Regex OpacityAttrRegex=new Regex(@"\bOpacity\s*=\s*""([^""]*)""",RegexOptions.Compiled|RegexOptions.IgnoreCase);

    public static IReadOnlyList<string> ExtractKeys(string? xml)
    {
        if(string.IsNullOrEmpty(xml))return Array.Empty<string>();
        string clean=XmlCommentRegex.Replace(xml!,string.Empty);
        var keys=new List<string>();
        var seen=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach(Match match in ImageTagRegex.Matches(clean))
        {
            if(keys.Count>=MaxImages)break;
            string attrs=match.Groups[1].Value;
            if(IsDecorativeElement(attrs))continue;
            var source=SourceAttrRegex.Match(attrs);
            if(!source.Success)continue;
            var binding=AssetKeyRegex.Match(source.Groups[1].Value);
            if(!binding.Success)continue;
            string key=binding.Groups[1].Value.Trim();
            if(!IsSubstantiveKey(key) || !seen.Add(key))continue;
            keys.Add(key);
        }
        return keys;
    }

    public static bool IsSubstantiveKey(string? key)
    {
        if(string.IsNullOrWhiteSpace(key))return false;
        string trimmed=key!.Trim();
        if(!SafeKeyRegex.IsMatch(trimmed))return false;
        if(trimmed.Contains("..") || trimmed[0]=='.' || trimmed[trimmed.Length-1]=='.')return false;
        return !DecorativeKeyRegex.IsMatch(trimmed);
    }

    private static bool IsDecorativeElement(string attrs)
    {
        if(NonInteractiveRegex.IsMatch(attrs) || HiddenVisibilityRegex.IsMatch(attrs))return true;
        var opacityMatch=OpacityAttrRegex.Match(attrs);
        if(opacityMatch.Success &&
            double.TryParse(opacityMatch.Groups[1].Value.Trim(),NumberStyles.Float,CultureInfo.InvariantCulture,out double opacity) &&
            opacity<0.5)
        {
            return true;
        }
        return false;
    }

    public static bool TryDetectMimeType(byte[] bytes,out string mimeType,out string extension)
    {
        mimeType="";extension="";
        if(bytes==null || bytes.Length<3)return false;
        if(bytes.Length>=8 && bytes[0]==0x89 && bytes[1]==0x50 && bytes[2]==0x4E && bytes[3]==0x47 &&
            bytes[4]==0x0D && bytes[5]==0x0A && bytes[6]==0x1A && bytes[7]==0x0A)
        {
            mimeType="image/png";extension=".png";return true;
        }
        if(bytes[0]==0xFF && bytes[1]==0xD8 && bytes[2]==0xFF)
        {
            mimeType="image/jpeg";extension=".jpg";return true;
        }
        if(bytes.Length>=12 && bytes[0]==0x52 && bytes[1]==0x49 && bytes[2]==0x46 && bytes[3]==0x46 &&
            bytes[8]==0x57 && bytes[9]==0x45 && bytes[10]==0x42 && bytes[11]==0x50)
        {
            mimeType="image/webp";extension=".webp";return true;
        }
        return false;
    }

    public static void Stage(string stagingDirectory,string? xml,IEnumerable<string> assetDirectories)
    {
        var keys=ExtractKeys(xml);
        if(keys.Count==0){Clear(stagingDirectory);return;}
        var dirs=new List<string>();
        var seenDirs=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        if(assetDirectories!=null)
        {
            foreach(string raw in assetDirectories)
            {
                if(string.IsNullOrWhiteSpace(raw))continue;
                string dir=raw.Trim();
                if(!seenDirs.Add(dir))continue;
                if(IsSafeDirectory(dir))dirs.Add(dir);
            }
        }
        if(dirs.Count==0){Clear(stagingDirectory);return;}

        var staged=new List<(string key,string fileName,string mimeType,byte[] bytes)>();
        long totalBytes=0;
        for(int i=0;i<keys.Count;i++)
        {
            string key=keys[i];
            string? source=FindAssetFile(dirs,key);
            if(source==null)continue;
            byte[]? bytes=ReadBoundedBytes(source,MaxImageBytes);
            if(bytes==null || bytes.Length==0)continue;
            if(totalBytes+bytes.Length>MaxTotalBytes)continue;
            if(!TryDetectMimeType(bytes,out string mimeType,out string ext))continue;
            totalBytes+=bytes.Length;
            string fileName=i.ToString("D2",CultureInfo.InvariantCulture)+"-"+SanitizeFileName(key)+ext;
            staged.Add((key,fileName,mimeType,bytes));
        }

        if(staged.Count==0){Clear(stagingDirectory);return;}

        string assetsDir=Path.Combine(stagingDirectory,AssetsDirectoryName);
        Directory.CreateDirectory(assetsDir);
        var keptFiles=new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var manifest=new StringBuilder();
        foreach(var item in staged)
        {
            string dest=Path.Combine(assetsDir,item.fileName);
            WriteAtomicBytes(dest,item.bytes);
            keptFiles.Add(item.fileName);
            manifest.Append(item.key).Append('\t').Append(item.fileName).Append('\t').Append(item.mimeType).Append('\n');
        }
        WriteAtomicText(Path.Combine(stagingDirectory,ManifestFileName),manifest.ToString());
        try
        {
            foreach(string existing in Directory.GetFiles(assetsDir))
            {
                string name=Path.GetFileName(existing);
                if(!keptFiles.Contains(name))DeleteFileIfPresent(existing);
            }
        }
        catch(Exception ex) when(!(ex is OutOfMemoryException)){}
    }

    public static void Clear(string stagingDirectory)
    {
        DeleteFileIfPresent(Path.Combine(stagingDirectory,ManifestFileName));
        string assetsDir=Path.Combine(stagingDirectory,AssetsDirectoryName);
        try{if(Directory.Exists(assetsDir))Directory.Delete(assetsDir,true);}
        catch(Exception ex) when(!(ex is OutOfMemoryException)){}
    }

    private static string SanitizeFileName(string key)
    {
        var sb=new StringBuilder(key.Length);
        foreach(char ch in key)
        {
            if((ch>='A' && ch<='Z') || (ch>='a' && ch<='z') || (ch>='0' && ch<='9') || ch=='_' || ch=='-')
                sb.Append(ch);
            else sb.Append('_');
        }
        return sb.Length>0 ? sb.ToString() : "image";
    }

    private static bool IsSafeDirectory(string path)
    {
        try{return Directory.Exists(path) && (File.GetAttributes(path)&FileAttributes.ReparsePoint)==0;}
        catch(Exception ex) when(!(ex is OutOfMemoryException)){return false;}
    }

    private static string? FindAssetFile(List<string> dirs,string key)
    {
        foreach(string dir in dirs)
        {
            foreach(string ext in SupportedExtensions)
            {
                string direct=Path.Combine(dir,key+ext);
                if(IsSafeFile(direct))return direct;
            }
            try
            {
                foreach(string candidate in Directory.GetFiles(dir))
                {
                    string ext=Path.GetExtension(candidate);
                    bool supported=false;
                    foreach(string allowed in SupportedExtensions)
                        if(string.Equals(ext,allowed,StringComparison.OrdinalIgnoreCase)){supported=true;break;}
                    if(!supported)continue;
                    if(string.Equals(Path.GetFileNameWithoutExtension(candidate),key,StringComparison.OrdinalIgnoreCase) && IsSafeFile(candidate))
                        return candidate;
                }
            }
            catch(Exception ex) when(!(ex is OutOfMemoryException)){}
        }
        return null;
    }

    private static bool IsSafeFile(string path)
    {
        try{return File.Exists(path) && (File.GetAttributes(path)&FileAttributes.ReparsePoint)==0;}
        catch(Exception ex) when(!(ex is OutOfMemoryException)){return false;}
    }

    private static byte[]? ReadBoundedBytes(string path,int limit)
    {
        try
        {
            if(!IsSafeFile(path))return null;
            using var stream=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.ReadWrite|FileShare.Delete);
            if(stream.Length<=0 || stream.Length>limit)return null;
            int length=(int)stream.Length;
            byte[] buffer=new byte[length];
            int offset=0;
            while(offset<length)
            {
                int read=stream.Read(buffer,offset,length-offset);
                if(read<=0)break;
                offset+=read;
            }
            if(offset!=length)return null;
            return buffer;
        }
        catch(Exception ex) when(!(ex is OutOfMemoryException)){return null;}
    }

    private static void WriteAtomicBytes(string path,byte[] bytes)
    {
        string temp=path+".tmp";
        File.WriteAllBytes(temp,bytes);
        if(File.Exists(path))File.Replace(temp,path,null);else File.Move(temp,path);
    }

    private static void WriteAtomicText(string path,string content)
    {
        string temp=path+".tmp";
        File.WriteAllText(temp,content,new UTF8Encoding(false));
        if(File.Exists(path))File.Replace(temp,path,null);else File.Move(temp,path);
    }

    private static void DeleteFileIfPresent(string path)
    {
        try{if(File.Exists(path))File.Delete(path);}
        catch(Exception ex) when(!(ex is OutOfMemoryException)){}
    }
}
