using UnrealBuildTool;

public class NewBernMarinaEditorTarget : TargetRules
{
	public NewBernMarinaEditorTarget(TargetInfo Target) : base(Target)
	{
		Type = TargetType.Editor;
		DefaultBuildSettings = BuildSettingsVersion.Latest;
		IncludeOrderVersion = EngineIncludeOrderVersion.Latest;
		ExtraModuleNames.Add("NewBernMarina");
	}
}
