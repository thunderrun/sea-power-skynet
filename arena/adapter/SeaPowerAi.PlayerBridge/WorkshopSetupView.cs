using System;
using UnityEngine;
using UnityEngine.EventSystems;
using UnityEngine.UI;
using Vuplex.WebView;

namespace SeaPowerAi.PlayerBridge;

// Own a separate browser surface: the game's mission scripting browser has its own lifecycle.
internal sealed class WorkshopSetupView : IDisposable
{
    private GameObject? canvas,events;
    private RectTransform? browserRect;
    private readonly Noesis.FrameworkElement viewport;
    private IWebView? web;
    private readonly Action close,failed;
    private Action? afterClose;
    private readonly string url;
    private bool ready,disposed;
    private float deadline,closeRequested;
    internal WorkshopSetupView(string url,Noesis.FrameworkElement viewport,Action close,Action failed){this.url=url;this.viewport=viewport;this.close=close;this.failed=failed;}
    internal async void Open(){
        try{
            canvas=new GameObject("Commander setup",typeof(RectTransform),typeof(Canvas),typeof(GraphicRaycaster));
            var surface=canvas.GetComponent<Canvas>();surface.renderMode=RenderMode.ScreenSpaceOverlay;surface.sortingOrder=32000;
            if(!EventSystem.current)events=new GameObject("Commander setup input",typeof(EventSystem),typeof(StandaloneInputModule));
            var prefab=CanvasWebViewPrefab.Instantiate();prefab.transform.SetParent(canvas.transform,false);
            browserRect=(RectTransform)prefab.transform;browserRect.anchorMin=browserRect.anchorMax=browserRect.pivot=Vector2.up;
            FitViewport();
            deadline=Time.unscaledTime+20;
            await prefab.WaitUntilInitialized();if(!canvas)return;
            web=prefab.WebView;
            if(!(web is IWithPopups popups)){failed();return;}
            // All third-party links on Providers use target=_blank. Never load a provider login in this view.
            popups.SetPopupMode(PopupMode.NotifyWithoutLoading);
            popups.PopupRequested+=(_,e)=>{
                if(canvas&&Uri.TryCreate(e.Url,UriKind.Absolute,out var link)&&
                    (link.Scheme==Uri.UriSchemeHttps||link.Scheme==Uri.UriSchemeHttp)&&string.IsNullOrEmpty(link.UserInfo))
                    Application.OpenURL(link.AbsoluteUri);
            };
            web.MessageEmitted+=(_,e)=>{
                if(!canvas)return;
                if(e.Value=="commander-ready")ready=true;
                if(e.Value=="commander-stay"){closeRequested=0;afterClose=null;}
                if(e.Value=="commander-close")CompleteClose();
            };
            web.LoadFailed+=(_,__)=>{if(canvas)failed();};web.Terminated+=(_,__)=>{if(canvas)failed();};
            web.LoadUrl(url);
        }catch(Exception e) when(!(e is OutOfMemoryException)){if(!disposed)failed();}
    }
    private void FitViewport(){
        if(browserRect==null||viewport.ActualWidth<=0||viewport.ActualHeight<=0)return;
        var top=viewport.PointToScreen(new Noesis.Point(0,0));
        var bottom=viewport.PointToScreen(new Noesis.Point(viewport.ActualWidth,viewport.ActualHeight));
        browserRect.anchoredPosition=new Vector2(top.X,-top.Y);
        browserRect.sizeDelta=new Vector2(bottom.X-top.X,bottom.Y-top.Y);
    }
    internal void Tick(){FitViewport();if(canvas&&!ready&&Time.unscaledTime>=deadline)failed();}
    private void CompleteClose(){var handoff=afterClose;afterClose=null;close();handoff?.Invoke();}
    internal void RequestClose(Action? handoff=null){
        // Let the editor flush its last keystroke. A second click can close a nonresponsive renderer.
        afterClose=handoff;
        if(!ready||web==null||closeRequested>0&&Time.unscaledTime-closeRequested>2){CompleteClose();return;}
        if(closeRequested==0){closeRequested=Time.unscaledTime;web.PostMessage("commander-leave");}
    }
    public void Dispose(){disposed=true;if(canvas)UnityEngine.Object.Destroy(canvas);canvas=null;if(events)UnityEngine.Object.Destroy(events);events=null;}
}
