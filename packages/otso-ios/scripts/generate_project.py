#!/usr/bin/env python3
"""Generate the dependency-free checked-in Xcode project using Python's standard library."""
from pathlib import Path
import hashlib
ROOT=Path(__file__).resolve().parents[1]
# The app's version is the newest one in its release notes, so a new version always comes with notes.
VERSION=next(l[3:].strip() for l in (ROOT/'Otso/ReleaseNotes.md').read_text().splitlines() if l.startswith('## '))
objects={}
def ident(key): return hashlib.sha1(key.encode()).hexdigest()[:24].upper()
def add(key,isa,**kwargs):
    i=ident(key); objects[i]={'isa':isa,**kwargs}; return i
def configlist(key,settings):
    cs=[]
    for name in ('Debug','Release'):
        s=dict(settings)
        s.update({'SWIFT_OPTIMIZATION_LEVEL':'-Onone' if name=='Debug' else '-O','DEBUG_INFORMATION_FORMAT':'dwarf','ONLY_ACTIVE_ARCH':'YES' if name=='Debug' else 'NO','SWIFT_ACTIVE_COMPILATION_CONDITIONS':'DEBUG' if name=='Debug' else ''})
        configuration={'name':name,'buildSettings':s}
        if key=='project': configuration['baseConfigurationReference']=ident('signingconfig')
        cs.append(add(key+name,'XCBuildConfiguration',**configuration))
    return add(key+'list','XCConfigurationList',buildConfigurations=cs,defaultConfigurationIsVisible=0,defaultConfigurationName='Release')
projectsettings={'IPHONEOS_DEPLOYMENT_TARGET':'17.0','SDKROOT':'iphoneos','SWIFT_VERSION':'5.0','CLANG_ENABLE_MODULES':'YES','ENABLE_USER_SCRIPT_SANDBOXING':'YES','CODE_SIGN_STYLE':'Automatic','REGISTER_APP_GROUPS':'YES','TARGETED_DEVICE_FAMILY':'1,2,6','SUPPORTS_MACCATALYST':'YES','SUPPORTS_MAC_DESIGNED_FOR_IPHONE_IPAD':'NO','MACOSX_DEPLOYMENT_TARGET':'14.0'}
signingref=add('signingconfig','PBXFileReference',lastKnownFileType='text.xcconfig',path='Config/Signing.xcconfig',sourceTree='SOURCE_ROOT')
projconfig=configlist('project',projectsettings)
products=[]; filerefs=[signingref]; targetids={}; phases={}
package=add('corepackage','XCLocalSwiftPackageReference',relativePath='OtsoKit')
for name in ('Otso','OtsoShare','OtsoWidget','OtsoUITests'):
    ext='app' if name=='Otso' else ('appex' if name in ('OtsoShare','OtsoWidget') else 'xctest')
    product=add(name+'product','PBXFileReference',explicitFileType='wrapper.application' if ext=='app' else ('wrapper.app-extension' if ext=='appex' else 'wrapper.cfbundle'),includeInIndex=0,path=name+'.'+ext,sourceTree='BUILT_PRODUCTS_DIR')
    products.append(product)
    if name=='Otso': files=sorted(ROOT.glob('Otso/**/*.swift'))
    elif name=='OtsoShare': files=sorted(ROOT.glob('ShareExtension/*.swift'))+[ROOT/'Otso/Services'/n for n in ('SharedStorage.swift','Keychain.swift','LinkContext.swift','OtsoServerLink.swift')]+[ROOT/'Otso/Support'/n for n in ('Compat.swift','FlowLayout.swift','Theme.swift')]
    elif name=='OtsoWidget': files=sorted(ROOT.glob('Widget/*.swift'))+[ROOT/'Otso/Services'/n for n in ('SharedStorage.swift','Keychain.swift','OtsoServerLink.swift')]
    else: files=sorted(ROOT.glob('OtsoUITests/*.swift'))
    builds=[]
    for f in files:
        path=str(f.relative_to(ROOT)); ref=add(path,'PBXFileReference',lastKnownFileType='sourcecode.swift',path=path,sourceTree='<group>')
        if ref not in filerefs: filerefs.append(ref)
        builds.append(add(name+path+'build','PBXBuildFile',fileRef=ref))
    sources=add(name+'sources','PBXSourcesBuildPhase',buildActionMask=2147483647,files=builds,runOnlyForDeploymentPostprocessing=0)
    frameworkfiles=[]; deps=[]
    if name!='OtsoUITests':
        dep=add(name+'core','XCSwiftPackageProductDependency',package=package,productName='OtsoKit'); deps=[dep]
        frameworkfiles=[add(name+'corebuild','PBXBuildFile',productRef=dep)]
        # The drafts hub client (Automerge) is only in the app, so the extensions stay small.
        if name=='Otso':
            drafts=add(name+'drafts','XCSwiftPackageProductDependency',package=package,productName='OtsoDrafts'); deps.append(drafts)
            frameworkfiles.append(add(name+'draftsbuild','PBXBuildFile',productRef=drafts))
    frameworks=add(name+'frameworks','PBXFrameworksBuildPhase',buildActionMask=2147483647,files=frameworkfiles,runOnlyForDeploymentPostprocessing=0)
    resourcefiles=[]
    if name=='Otso':
        asset=add('assets','PBXFileReference',lastKnownFileType='folder.assetcatalog',path='Otso/Assets.xcassets',sourceTree='<group>'); filerefs.append(asset)
        notes=add('releasenotes','PBXFileReference',lastKnownFileType='net.daringfireball.markdown',path='Otso/ReleaseNotes.md',sourceTree='<group>'); filerefs.append(notes)
        resourcefiles=[add('assetsbuild','PBXBuildFile',fileRef=asset),add('releasenotesbuild','PBXBuildFile',fileRef=notes)]
    resources=add(name+'resources','PBXResourcesBuildPhase',buildActionMask=2147483647,files=resourcefiles,runOnlyForDeploymentPostprocessing=0)
    buildphases=[sources,frameworks,resources]
    # When it was built (seconds since 1970), for Settings: written on every build, before the app is signed.
    if name=='Otso': buildphases.append(add('builddate','PBXShellScriptBuildPhase',name='Record Build Date',alwaysOutOfDate=1,buildActionMask=2147483647,files=[],inputPaths=[],outputPaths=['$(TARGET_BUILD_DIR)/$(UNLOCALIZED_RESOURCES_FOLDER_PATH)/BuildDate.txt'],runOnlyForDeploymentPostprocessing=0,shellPath='/bin/sh',shellScript='date +%s > "$SCRIPT_OUTPUT_FILE_0"'))
    settings={'PRODUCT_NAME':'$(TARGET_NAME)','PRODUCT_BUNDLE_IDENTIFIER':{'Otso':'run.otso.app','OtsoShare':'run.otso.app.share','OtsoWidget':'run.otso.app.widget','OtsoUITests':'run.otso.app.uitests'}[name],'GENERATE_INFOPLIST_FILE':'NO','LD_RUNPATH_SEARCH_PATHS':'$(inherited) @executable_path/Frameworks','MARKETING_VERSION':VERSION,'CURRENT_PROJECT_VERSION':'1'}
    if name=='OtsoUITests': settings.update({'GENERATE_INFOPLIST_FILE':'YES','TEST_TARGET_NAME':'Otso'})
    else:
        plist,ent={'Otso':('App-Info','App'),'OtsoShare':('Share-Info','Share'),'OtsoWidget':('Widget-Info','Widget')}[name]
        settings.update({'INFOPLIST_FILE':f'Config/{plist}.plist','CODE_SIGN_ENTITLEMENTS':f'Config/{ent}.entitlements','CODE_SIGN_ENTITLEMENTS[sdk=macosx*]':f'Config/{ent}-mac.entitlements'})
    if name=='Otso': settings.update({'ASSETCATALOG_COMPILER_APPICON_NAME':'AppIcon'})
    if name in ('OtsoShare','OtsoWidget'): settings.update({'APPLICATION_EXTENSION_API_ONLY':'YES','SKIP_INSTALL':'YES','LD_RUNPATH_SEARCH_PATHS':'$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks'})
    targetids[name]=add(name+'target','PBXNativeTarget',buildConfigurationList=configlist(name,settings),buildPhases=buildphases,buildRules=[],dependencies=[],name=name,packageProductDependencies=deps,productName=name,productReference=product,productType={'Otso':'com.apple.product-type.application','OtsoShare':'com.apple.product-type.app-extension','OtsoWidget':'com.apple.product-type.app-extension','OtsoUITests':'com.apple.product-type.bundle.ui-testing'}[name])
proxy=add('shareproxy','PBXContainerItemProxy',containerPortal=ident('project'),proxyType=1,remoteGlobalIDString=targetids['OtsoShare'],remoteInfo='OtsoShare')
dep=add('sharedep','PBXTargetDependency',target=targetids['OtsoShare'],targetProxy=proxy)
wproxy=add('widgetproxy','PBXContainerItemProxy',containerPortal=ident('project'),proxyType=1,remoteGlobalIDString=targetids['OtsoWidget'],remoteInfo='OtsoWidget')
wdep=add('widgetdep','PBXTargetDependency',target=targetids['OtsoWidget'],targetProxy=wproxy)
objects[targetids['Otso']]['dependencies']=[dep,wdep]
embedfile=add('embedshare','PBXBuildFile',fileRef=ident('OtsoShareproduct'),settings={'ATTRIBUTES':['RemoveHeadersOnCopy']})
embedwidget=add('embedwidget','PBXBuildFile',fileRef=ident('OtsoWidgetproduct'),settings={'ATTRIBUTES':['RemoveHeadersOnCopy']})
embed=add('embedphase','PBXCopyFilesBuildPhase',buildActionMask=2147483647,dstPath='',dstSubfolderSpec=13,files=[embedfile,embedwidget],name='Embed App Extensions',runOnlyForDeploymentPostprocessing=0)
objects[targetids['Otso']]['buildPhases'].append(embed)
proxy=add('appproxy','PBXContainerItemProxy',containerPortal=ident('project'),proxyType=1,remoteGlobalIDString=targetids['Otso'],remoteInfo='Otso')
objects[targetids['OtsoUITests']]['dependencies']=[add('appdep','PBXTargetDependency',target=targetids['Otso'],targetProxy=proxy)]
productgroup=add('products','PBXGroup',children=products,name='Products',sourceTree='<group>')
main=add('main','PBXGroup',children=filerefs+[productgroup],sourceTree='<group>')
targetattributes={targetids['OtsoUITests']:{'TestTargetID':targetids['Otso']}}
for appname in ('Otso','OtsoShare','OtsoWidget'):
    targetattributes[targetids[appname]]={'SystemCapabilities':{'com.apple.ApplicationGroups.iOS':{'enabled':1}}}
project=add('project','PBXProject',attributes={'BuildIndependentTargetsInParallel':'YES','LastUpgradeCheck':'2600','TargetAttributes':targetattributes},buildConfigurationList=projconfig,compatibilityVersion='Xcode 14.0',developmentRegion='en',hasScannedForEncodings=0,knownRegions=['en','Base'],mainGroup=main,productRefGroup=productgroup,projectDirPath='',projectRoot='',targets=list(targetids.values()),packageReferences=[package])
def serialize(v,indent=0):
    if isinstance(v,dict): return '{\n'+''.join('\t'*(indent+1)+quote(k)+' = '+serialize(val,indent+1)+';\n' for k,val in v.items())+'\t'*indent+'}'
    if isinstance(v,list): return '('+', '.join(serialize(x,indent) for x in v)+')'
    if isinstance(v,int): return str(v)
    if v in objects: return v
    return quote(v)
def quote(v): return '"'+str(v).replace('\\','\\\\').replace('"','\\"')+'"'
projectdir=ROOT/'Otso.xcodeproj'; projectdir.mkdir(exist_ok=True)
(projectdir/'project.pbxproj').write_text('// !$*UTF8*$!\n'+serialize({'archiveVersion':1,'classes':{},'objectVersion':56,'objects':objects,'rootObject':project})+'\n')
schemedir=projectdir/'xcshareddata/xcschemes'; schemedir.mkdir(parents=True,exist_ok=True)
def ref(name): return f'<BuildableReference BuildableIdentifier="primary" BlueprintIdentifier="{targetids[name]}" BuildableName="{name}.app" BlueprintName="{name}" ReferencedContainer="container:Otso.xcodeproj"/>'
(schemedir/'Otso.xcscheme').write_text(f'''<?xml version="1.0" encoding="UTF-8"?>
<Scheme LastUpgradeVersion="2600" version="1.3">
<BuildAction parallelizeBuildables="YES" buildImplicitDependencies="YES"><BuildActionEntries><BuildActionEntry buildForTesting="YES" buildForRunning="YES" buildForProfiling="YES" buildForArchiving="YES" buildForAnalyzing="YES">{ref('Otso')}</BuildActionEntry></BuildActionEntries></BuildAction>
<TestAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" shouldUseLaunchSchemeArgsEnv="YES"><Testables><TestableReference skipped="NO">{ref('OtsoUITests').replace('.app','.xctest')}</TestableReference></Testables></TestAction>
<LaunchAction buildConfiguration="Debug" selectedDebuggerIdentifier="Xcode.DebuggerFoundation.Debugger.LLDB" selectedLauncherIdentifier="Xcode.IDEFoundation.Launcher.LLDB" launchStyle="0" useCustomWorkingDirectory="NO" ignoresPersistentStateOnLaunch="NO" debugDocumentVersioning="YES" debugServiceExtension="internal" allowLocationSimulation="YES"><BuildableProductRunnable runnableDebuggingMode="0">{ref('Otso')}</BuildableProductRunnable></LaunchAction>
<ProfileAction buildConfiguration="Release" shouldUseLaunchSchemeArgsEnv="YES" savedToolIdentifier="" useCustomWorkingDirectory="NO" debugDocumentVersioning="YES"><BuildableProductRunnable runnableDebuggingMode="0">{ref('Otso')}</BuildableProductRunnable></ProfileAction><AnalyzeAction buildConfiguration="Debug"/><ArchiveAction buildConfiguration="Release" revealArchiveInOrganizer="YES"/>
</Scheme>''')
print(projectdir)
