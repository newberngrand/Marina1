#include "Marina.h"
#include "Camera/CameraActor.h"
#include "Camera/CameraComponent.h"
#include "Camera/PlayerCameraManager.h"
#include "Components/CapsuleComponent.h"
#include "Components/InstancedStaticMeshComponent.h"
#include "Components/SpotLightComponent.h"
#include "Components/StaticMeshComponent.h"
#include "Engine/Canvas.h"
#include "Engine/Engine.h"
#include "Engine/StaticMesh.h"
#include "Engine/World.h"
#include "EngineUtils.h"
#include "GameFramework/CharacterMovementComponent.h"
#include "GameFramework/PlayerController.h"
#include "InputCoreTypes.h"
#include "Misc/App.h"
#include "Misc/CommandLine.h"
#include "Misc/FileHelper.h"
#include "Misc/Parse.h"
#include "Misc/Paths.h"
#include "HAL/PlatformMisc.h"
#include "UnrealClient.h"

DEFINE_LOG_CATEGORY_STATIC(LogMarina, Log, All);

// ---------------------------------------------------------------- the visitor
AMarinaCharacter::AMarinaCharacter()
{
	PrimaryActorTick.bCanEverTick = true;
	GetCapsuleComponent()->InitCapsuleSize(28.f, 88.f);
	Camera = CreateDefaultSubobject<UCameraComponent>(TEXT("Camera"));
	Camera->SetupAttachment(GetCapsuleComponent());
	Camera->SetRelativeLocation(FVector(0, 0, 76.f)); // eyes 5.4 ft up
	Camera->bUsePawnControlRotation = true;
	Camera->SetFieldOfView(85.f);
	UCharacterMovementComponent* M = GetCharacterMovement();
	M->MaxWalkSpeed = WalkSpeed;
	M->MaxStepHeight = 32.f;
	M->SetWalkableFloorAngle(50.f);
	M->bCanWalkOffLedges = false;              // nobody falls in the river
	M->PerchRadiusThreshold = 10.f;
	M->BrakingDecelerationWalking = 1200.f;
	M->BrakingDecelerationFlying = 3000.f;
	bSelfTest = FParse::Param(FCommandLine::Get(), TEXT("MarinaWalkTest"));
}

void AMarinaCharacter::SetFlying(bool bOn)
{
	bFlying = bOn;
	UCharacterMovementComponent* M = GetCharacterMovement();
	if (bOn) { M->SetMovementMode(MOVE_Flying); AddActorWorldOffset(FVector(0, 0, 60.f)); }
	else M->SetMovementMode(MOVE_Falling);
}

void AMarinaCharacter::Tick(float Dt)
{
	Super::Tick(Dt);
	if (bSelfTest) { SelfTest(Dt); return; }
	APlayerController* PC = Cast<APlayerController>(GetController());
	if (!PC) return;

	float DX = 0, DY = 0;
	PC->GetInputMouseDelta(DX, DY);
	const float Stick = 110.f * Dt;
	auto Dead = [](float V) { return FMath::Abs(V) < 0.18f ? 0.f : V; };
	AddControllerYawInput(DX * 0.9f + Dead(PC->GetInputAnalogKeyState(EKeys::Gamepad_RightX)) * Stick / 2.5f);
	AddControllerPitchInput(-DY * 0.9f - Dead(PC->GetInputAnalogKeyState(EKeys::Gamepad_RightY)) * Stick / 2.5f);

	auto Down = [PC](const FKey& A, const FKey& B) { return PC->IsInputKeyDown(A) || PC->IsInputKeyDown(B) ? 1.f : 0.f; };
	const float F = FMath::Clamp(Down(EKeys::W, EKeys::Up) - Down(EKeys::S, EKeys::Down) + Dead(PC->GetInputAnalogKeyState(EKeys::Gamepad_LeftY)), -1.f, 1.f);
	const float R = FMath::Clamp(Down(EKeys::D, EKeys::Right) - Down(EKeys::A, EKeys::Left) + Dead(PC->GetInputAnalogKeyState(EKeys::Gamepad_LeftX)), -1.f, 1.f);
	const bool bFast = PC->IsInputKeyDown(EKeys::LeftShift) || PC->IsInputKeyDown(EKeys::Gamepad_LeftShoulder);

	if (PC->WasInputKeyJustPressed(EKeys::F) || PC->WasInputKeyJustPressed(EKeys::Gamepad_FaceButton_Top)) SetFlying(!bFlying);
	if (PC->WasInputKeyJustPressed(EKeys::Escape)) PC->ConsoleCommand(TEXT("quit"));

	UCharacterMovementComponent* M = GetCharacterMovement();
	const FRotator Look = GetControlRotation();
	if (bFlying)
	{
		M->MaxFlySpeed = bFast ? FlySpeed * 4.f : FlySpeed;
		AddMovementInput(Look.Vector(), F);
		AddMovementInput(FRotationMatrix(Look).GetScaledAxis(EAxis::Y), R);
		AddMovementInput(FVector::UpVector, Down(EKeys::SpaceBar, EKeys::E) - Down(EKeys::C, EKeys::Q));
	}
	else
	{
		M->MaxWalkSpeed = bFast ? JogSpeed : WalkSpeed;
		const FRotator Yaw(0, Look.Yaw, 0);
		AddMovementInput(Yaw.Vector(), F);
		AddMovementInput(FRotationMatrix(Yaw).GetScaledAxis(EAxis::Y), R);
	}
	// if a landing misses the docks, go back into the air instead of under the river
	if (GetActorLocation().Z < -60.f) { SetActorLocation(GetActorLocation() + FVector(0, 0, 500.f)); SetFlying(true); }
}

void AMarinaCharacter::SelfTest(float Dt)
{
	// straight ahead from the start: riverwalk, down the gangway, through the gate and along the dock to its end
	TestTime += Dt;
	if (TestTime < 2.f) { TestStart = GetActorLocation(); return; }
	AddMovementInput(GetActorForwardVector(), 1.f);
	GetCharacterMovement()->MaxWalkSpeed = JogSpeed;
	if (TestTime - LastLog >= 1.f)
	{
		LastLog = TestTime;
		const FVector P = GetActorLocation();
		UE_LOG(LogMarina, Display, TEXT("WALKTEST t=%.0f moved=%.0f feet_z=%.1f onfloor=%d"), TestTime, FVector::Dist2D(P, TestStart), P.Z - 88.f, GetCharacterMovement()->IsMovingOnGround() ? 1 : 0);
	}
	if (TestTime > 50.f) { UE_LOG(LogMarina, Display, TEXT("WALKTEST done")); FPlatformMisc::RequestExit(false); }
}

void AMarinaCharacter::Slip(const FString& Key)
{
	for (TActorIterator<AMarinaInfo> It(GetWorld()); It; ++It)
		for (int32 i = 0; i < It->SlipKeys.Num() && i < It->SlipSpots.Num(); ++i)
			if (It->SlipKeys[i].Equals(Key, ESearchCase::IgnoreCase))
			{
				SetActorLocation(It->SlipSpots[i] + FVector(0, 0, 95.f), false, nullptr, ETeleportType::TeleportPhysics);
				bFlying = false; GetCharacterMovement()->SetMovementMode(MOVE_Walking);
				return;
			}
}

// ---------------------------------------------------------------- slip names
AMarinaInfo::AMarinaInfo() { SetRootComponent(CreateDefaultSubobject<USceneComponent>(TEXT("Root"))); }

int32 AMarinaInfo::Nearest(const FVector& P, float MaxDist) const
{
	int32 Best = INDEX_NONE; double BD = FMath::Square((double)MaxDist);
	for (int32 i = 0; i < SlipSpots.Num() && i < SlipKeys.Num(); ++i)
	{
		const double D = FVector::DistSquared2D(P, SlipSpots[i]);
		if (D < BD) { BD = D; Best = i; }
	}
	return Best;
}

// ---------------------------------------------------------------- many copies of one thing
AMarinaCopies::AMarinaCopies()
{
	Copies = CreateDefaultSubobject<UInstancedStaticMeshComponent>(TEXT("Copies"));
	SetRootComponent(Copies);
	Copies->SetMobility(EComponentMobility::Static);
}

void AMarinaCopies::Fill(UStaticMesh* Mesh, const TArray<FTransform>& Transforms, const TArray<FLinearColor>& Colors)
{
	Modify(); Copies->Modify();
	Copies->ClearInstances();
	Copies->SetStaticMesh(Mesh);
	const bool bColors = Colors.Num() == Transforms.Num() && Colors.Num() > 0;
	Copies->SetNumCustomDataFloats(bColors ? 3 : 0);
	Copies->AddInstances(Transforms, false, true);
	if (bColors) for (int32 i = 0; i < Colors.Num(); ++i)
	{
		const float C[3] = { Colors[i].R, Colors[i].G, Colors[i].B };
		Copies->SetCustomData(i, MakeArrayView(C, 3), false);
	}
	Copies->MarkRenderStateDirty();
}

// ---------------------------------------------------------------- the train
AMarinaTrain::AMarinaTrain()
{
	PrimaryActorTick.bCanEverTick = true;
	SetRootComponent(CreateDefaultSubobject<USceneComponent>(TEXT("Root")));
}

void AMarinaTrain::MakeUp()
{
	Length = 0.f;
	for (int32 i = 1; i < Track.Num(); ++i) Length += FVector::Dist(Track[i - 1], Track[i]);
	if (Length <= 0.f || !Loco) return;
	// the pieces are made fresh each time and never saved with the level
	for (int32 i = 0; i <= NumCars; ++i)
	{
		UStaticMesh* Mesh = i == 0 ? Loco.Get() : (Cars.Num() ? Cars[(i * 7 + i / 4) % Cars.Num()].Get() : nullptr);
		if (!Mesh) continue;
		UStaticMeshComponent* C = NewObject<UStaticMeshComponent>(this, NAME_None, RF_Transient);
		C->SetMobility(EComponentMobility::Movable);
		C->SetStaticMesh(Mesh);
		C->SetCollisionEnabled(ECollisionEnabled::NoCollision);
		C->SetupAttachment(GetRootComponent());
		C->RegisterComponent();
		Units.Add(C);
	}
	if (Units.Num())
	{
		USpotLightComponent* Lamp = NewObject<USpotLightComponent>(this, NAME_None, RF_Transient);
		Lamp->SetMobility(EComponentMobility::Movable);
		Lamp->SetupAttachment(Units[0]);
		Lamp->SetUsingAbsoluteScale(true);
		Lamp->SetRelativeTransform(FTransform(FRotator(-3.f, 0.f, 0.f), FVector(880.f, 0.f, 400.f)).GetRelativeTransform(LocoFit));
		Lamp->SetIntensityUnits(ELightUnits::Candelas);
		Lamp->SetIntensity(20000.f);
		Lamp->SetAttenuationRadius(12000.f);
		Lamp->SetOuterConeAngle(14.f);
		Lamp->SetInnerConeAngle(4.f);
		Lamp->SetLightColor(FLinearColor(1.f, 0.88f, 0.68f));
		Lamp->SetCastShadows(false);
		Lamp->RegisterComponent();
	}
	Head = StartAt;
	UE_LOG(LogMarina, Display, TEXT("TRAIN ready: %d pieces, %.0f m of track"), Units.Num(), Length / 100.f);
}

bool AMarinaTrain::PointAt(float D, FVector& Out) const
{
	if (D < 0) return false;
	for (int32 i = 1; i < Track.Num(); ++i)
	{
		const FVector Seg = Track[i] - Track[i - 1]; const float L = Seg.Size();
		if (D <= L && L > 0) { Out = Track[i - 1] + Seg * (D / L); return true; }
		D -= L;
	}
	return false;
}

void AMarinaTrain::Tick(float Dt)
{
	Super::Tick(Dt);
	if (!Units.Num()) MakeUp();
	if (Length <= 0 || !Units.Num()) return;
	Head += Speed * Dt;
	if (FilmHead >= 0.f) { Head = FilmHead; Rest = 0.f; }
	else if (Head - LocoGap - CarGap * NumCars > Length) { Rest += Dt; if (Rest > RestSeconds) { Rest = 0; Head = 0; } }
	for (int32 i = 0; i < Units.Num(); ++i)
	{
		// every piece rides on its two sets of wheels, so it tips smoothly where the track climbs to the bridge
		const float Mid = i == 0 ? Head : Head - LocoGap - CarGap * (i - 1), Half = i == 0 ? 579.f : 457.f;
		FVector Front, Back; const bool bOn = PointAt(Mid + Half, Front) && PointAt(Mid - Half, Back);
		Units[i]->SetVisibility(bOn, true);
		if (bOn) Units[i]->SetWorldTransform((i == 0 ? LocoFit : FTransform::Identity) * FTransform((Front - Back).Rotation(), (Front + Back) * 0.5f));
	}
	const int32 Second = FMath::FloorToInt(GetWorld()->GetTimeSeconds());
	if (GetWorld()->IsGameWorld() && Second / 10 != LastLog) { LastLog = Second / 10; UE_LOG(LogMarina, Display, TEXT("TRAIN t=%d engine at %s"), Second, *Units[0]->GetComponentLocation().ToCompactString()); }
}

// ---------------------------------------------------------------- seagulls
AMarinaGulls::AMarinaGulls()
{
	PrimaryActorTick.bCanEverTick = true;
	SetRootComponent(CreateDefaultSubobject<USceneComponent>(TEXT("Root")));
}

UStaticMeshComponent* AMarinaGulls::Make(UStaticMesh* Mesh, float Size)
{
	UStaticMeshComponent* C = NewObject<UStaticMeshComponent>(this, NAME_None, RF_Transient);
	C->SetMobility(EComponentMobility::Movable);
	C->SetStaticMesh(Mesh);
	C->SetCollisionEnabled(ECollisionEnabled::NoCollision);
	C->SetBoundsScale(1.6f);   // room for the wings to beat
	C->SetupAttachment(GetRootComponent());
	C->SetRelativeScale3D(FVector(Size));
	C->SetCustomPrimitiveDataFloat(0, Dice.FRandRange(17.f, 21.f));   // about three wingbeats a second
	C->SetCustomPrimitiveDataFloat(1, Dice.FRandRange(0.f, 6.28f));
	C->SetCustomPrimitiveDataFloat(2, 0.f);
	C->RegisterComponent();
	return C;
}

FVector AMarinaGulls::Path(const FFlyer& B, float A)
{
	return B.Middle + FVector(B.Size * (FMath::Cos(A) + 0.28f * FMath::Cos(2.f * A + B.Wide)), B.Size * (0.85f * FMath::Sin(A) + 0.2f * FMath::Sin(2.f * A + 2.f * B.Wide)), 260.f * FMath::Sin(A + B.Wide) + 90.f * FMath::Sin(3.f * A));
}

void AMarinaGulls::BeginPlay()
{
	Super::BeginPlay();
	if (!FlyMesh || !StandMesh || !HeadMesh) return;
	auto Pick = [this](float From, float To) { return (float)Dice.FRandRange(From, To); };
	for (const FVector& C : Circles)
	{
		Flyers.Add({ C, Pick(1300.f, 3200.f), Pick(0.f, 6.28f), Pick(0.f, 6.28f), Pick(0.f, 1.f) < 0.5f ? -1.f : 1.f, Pick(820.f, 1050.f), 0.f });
		Flying.Add(Make(FlyMesh, Pick(0.94f, 1.08f)));
	}
	for (const FTransform& P : Perches)
	{
		Sitters.Add({ P.GetLocation(), (float)P.Rotator().Yaw, 0.f, 0.f, 0.f, 0.f, Pick(0.f, 3.f) });
		const float Size = Pick(0.94f, 1.08f);
		Bodies.Add(Make(StandMesh, Size));
		UStaticMeshComponent* H = Make(HeadMesh, 1.f);
		H->AttachToComponent(Bodies.Last(), FAttachmentTransformRules::KeepRelativeTransform);
		H->SetRelativeLocation(Neck);
		Heads.Add(H);
	}
	UE_LOG(LogMarina, Display, TEXT("GULLS %d flying, %d sitting"), Flying.Num(), Bodies.Num());
}

void AMarinaGulls::Tick(float Dt)
{
	Super::Tick(Dt);
	const float Now = GetWorld()->GetTimeSeconds();
	for (int32 i = 0; i < Flying.Num(); ++i)
	{
		FFlyer& B = Flyers[i];
		const float E = 0.02f * B.Turn;
		const FVector P = Path(B, B.Angle), Next = Path(B, B.Angle + E), Last = Path(B, B.Angle - E);
		const FVector Way = (Next - Last) * 0.5f, Bend = Next + Last - 2.f * P;
		const float Step = FMath::Max(1.f, (float)Way.Size());                                   // cm flown per step along the path
		const float Sideways = (Way.X * Bend.Y - Way.Y * Bend.X) / (Step * Step * Step);         // how tightly it is turning, right is positive
		const float Bank = FMath::Clamp(FMath::RadiansToDegrees(FMath::Atan(B.Speed * B.Speed * Sideways / 981.f)), -55.f, 55.f);
		const float Climb = Way.Z / Step;
		const float Want = Climb > 0.05f || FMath::Sin(Now * 0.5f + B.Wide * 3.f) > 0.75f ? 1.f : 0.f;   // beats its wings to climb, glides down
		B.Flap = FMath::FInterpTo(B.Flap, Want, Dt, 2.f);
		Flying[i]->SetWorldLocationAndRotation(P, FRotator(FMath::RadiansToDegrees(FMath::Asin(Climb)) * 0.7f + 3.f * B.Flap, FMath::RadiansToDegrees(FMath::Atan2(Way.Y, Way.X)), Bank));
		Flying[i]->SetCustomPrimitiveDataFloat(2, B.Flap);
		B.Angle += E * B.Speed * Dt / Step;
	}
	for (int32 i = 0; i < Bodies.Num(); ++i)
	{
		FSitter& B = Sitters[i];
		if ((B.Wait -= Dt) < 0.f) { B.Wait = Dice.FRandRange(0.7f, 4.f); B.ToLook = Dice.FRandRange(-75.f, 75.f); B.ToNod = Dice.FRandRange(-14.f, 8.f); }   // quick looks about, as gulls do
		B.Look = FMath::FInterpTo(B.Look, B.ToLook, Dt, 7.f); B.Nod = FMath::FInterpTo(B.Nod, B.ToNod, Dt, 7.f);
		const bool bAfloat = B.At.Z < 0.f; const float W = Now * 0.9f + i * 1.7f;
		Bodies[i]->SetWorldLocationAndRotation(B.At + FVector(0, 0, bAfloat ? 1.6f * FMath::Sin(W) : 0.f), FRotator(bAfloat ? 3.f * FMath::Sin(W * 1.3f) : 0.f, B.Yaw + (bAfloat ? 14.f * FMath::Sin(W * 0.21f) : 0.f), bAfloat ? 3.f * FMath::Cos(W) : 0.f));
		Heads[i]->SetRelativeRotation(FRotator(B.Nod, B.Look, 0.f));
	}
}

void AMarinaGulls::Direct(int32 Index, bool bShow, const FVector& At, const FRotator& Turn, float Flap)
{
	while (bShow && FlyMesh && Directed.Num() <= Index) Directed.Add(Make(FlyMesh, 1.f));
	if (!Directed.IsValidIndex(Index)) return;
	Directed[Index]->SetVisibility(bShow);
	if (!bShow) return;
	Directed[Index]->SetWorldLocationAndRotation(At, Turn);
	Directed[Index]->SetCustomPrimitiveDataFloat(2, Flap);
}

// ---------------------------------------------------------------- on-screen text
void AMarinaHUD::DrawHUD()
{
	Super::DrawHUD();
	if (!Canvas || !GEngine || !PlayerOwner || FParse::Param(FCommandLine::Get(), TEXT("NoMarinaText"))) return;
	FString Dir; if (FParse::Value(FCommandLine::Get(), TEXT("MarinaShots="), Dir) || FParse::Value(FCommandLine::Get(), TEXT("MarinaFilm="), Dir)) return;
	Shown += GetWorld()->GetDeltaSeconds();
	const APawn* P = PlayerOwner->GetPawn(); if (!P) return;
	if (!Info.IsValid()) for (TActorIterator<AMarinaInfo> It(GetWorld()); It; ++It) { Info = *It; break; }
	const float K = FMath::Max(1.f, Canvas->ClipY / 1080.f);
	UFont* Font = GEngine->GetMediumFont();
	FString Where;
	if (Info.IsValid())
	{
		const int32 I = Info->Nearest(P->GetActorLocation(), 1500.f);
		if (I != INDEX_NONE) Where = FString::Printf(TEXT("%s Dock  -  near slip %s"), *Info->SlipKeys[I].Left(1), *Info->SlipKeys[I]);
	}
	if (!Where.IsEmpty()) DrawText(Where, FLinearColor(1, 1, 1, 0.9f), 28 * K, 24 * K, Font, 1.5f * K);
	if (Shown < 14.f)
		DrawText(TEXT("W A S D walk    Mouse look    Shift jog    F fly (Space up, C down)    Esc quit"),
			FLinearColor(1, 1, 1, FMath::Clamp(14.f - Shown, 0.f, 1.f) * 0.9f), 28 * K, Canvas->ClipY - 56 * K, Font, 1.4f * K);
}

// ---------------------------------------------------------------- game rules and the photographer
AMarinaGameMode::AMarinaGameMode()
{
	PrimaryActorTick.bCanEverTick = true;
	DefaultPawnClass = AMarinaCharacter::StaticClass();
	HUDClass = AMarinaHUD::StaticClass();
}

void AMarinaGameMode::BeginPlay()
{
	Super::BeginPlay();
	FString Route;
	if (FParse::Value(FCommandLine::Get(), TEXT("MarinaFilm="), Route)) { if (!LoadFilm(Route)) FPlatformMisc::RequestExit(false); return; }
	if (!FParse::Value(FCommandLine::Get(), TEXT("MarinaShots="), ShotDir)) return;
	for (TActorIterator<AActor> It(GetWorld()); It; ++It) if (It->ActorHasTag(TEXT("Shot"))) Shots.Add(*It);
	Shots.Sort([](const TWeakObjectPtr<AActor>& A, const TWeakObjectPtr<AActor>& B) { return A->Tags.Last().LexicalLess(B->Tags.Last()); });
	UE_LOG(LogMarina, Display, TEXT("SHOTS %d cameras"), Shots.Num());
	ShotIndex = 0;
}

void AMarinaGameMode::Tick(float Dt)
{
	Super::Tick(Dt);
	if (Film.Num()) { if (APlayerController* P = GetWorld()->GetFirstPlayerController()) FilmTick(P); return; }
	if (ShotIndex < 0) return;
	APlayerController* PC = GetWorld()->GetFirstPlayerController();
	if (!PC) return;
	ShotTime += Dt;
	if (ShotIndex >= Shots.Num()) { if (ShotTime > 2.f) FPlatformMisc::RequestExit(false); return; }
	AActor* Cam = Shots[ShotIndex].Get();
	if (Cam && PC->GetViewTarget() != Cam) PC->SetViewTarget(Cam);
	const float Settle = ShotIndex == 0 ? 14.f : 4.f; // let light, reflections and textures settle
	if (!bTaken && FpsFrame == 0 && ShotTime > Settle - 2.f) { FpsFrom = FPlatformTime::Seconds(); FpsFrame = GFrameCounter; }
	if (!bTaken && ShotTime > Settle)
	{
		const FString Name = Cam ? Cam->Tags.Last().ToString() : FString::FromInt(ShotIndex);
		FScreenshotRequest::RequestScreenshot(FPaths::Combine(ShotDir, Name + TEXT(".png")), false, false);
		UE_LOG(LogMarina, Display, TEXT("SHOT %s fps=%.0f"), *Name, (GFrameCounter - FpsFrame) / FMath::Max(0.001, FPlatformTime::Seconds() - FpsFrom));
		FpsFrame = 0;
		bTaken = true;
	}
	if (ShotTime > Settle + 1.f) { ++ShotIndex; ShotTime = 0.f; bTaken = false; }
}

// ---------------------------------------------------------------- the film camera
bool AMarinaGameMode::LoadFilm(const FString& File)
{
	TArray<FString> Lines;
	if (!FFileHelper::LoadFileToStringArray(Lines, *File)) { UE_LOG(LogMarina, Error, TEXT("FILM cannot read %s"), *File); return false; }
	for (const FString& Line : Lines)
	{
		TArray<FString> V; Line.ParseIntoArrayWS(V);
		if (V.Num() < 8) continue;
		auto N = [&V](int32 i) { return FCString::Atod(*V[i]); };
		FFilmPoint P{ V[0], FVector(N(1), N(2), N(3)), FRotator(N(4), N(5), 0), (float)N(6), (float)N(7), {} };
		for (int32 i = 8; i + 6 < V.Num(); i += 7) P.Gulls.Add({ FVector(N(i), N(i + 1), N(i + 2)), FRotator(N(i + 3), N(i + 4), N(i + 5)), (float)N(i + 6) });
		Film.Add(P);
	}
	FParse::Value(FCommandLine::Get(), TEXT("MarinaFilmOut="), FilmDir);
	FParse::Value(FCommandLine::Get(), TEXT("MarinaFilmEvery="), FilmEvery);
	FilmEvery = FMath::Max(1, FilmEvery);
	FilmCamera = GetWorld()->SpawnActor<ACameraActor>();
	if (!FilmCamera || !Film.Num()) return false;
	FilmCamera->GetCameraComponent()->SetMobility(EComponentMobility::Movable);
	FilmCamera->GetCameraComponent()->SetConstraintAspectRatio(false);
	FilmWait = 600; // let light, reflections and textures settle first
	UE_LOG(LogMarina, Display, TEXT("FILM %d ticks"), Film.Num());
	return true;
}

void AMarinaGameMode::FilmTick(APlayerController* PC)
{
	if (FilmAt >= Film.Num()) { if (++FilmWait > 120) { UE_LOG(LogMarina, Display, TEXT("FILM done")); FPlatformMisc::RequestExit(false); Film.Empty(); } return; }
	const FFilmPoint& P = Film[FilmAt];
	if (PC->GetViewTarget() != FilmCamera) PC->SetViewTarget(FilmCamera);
	FilmCamera->SetActorLocationAndRotation(P.At, P.Look);
	FilmCamera->GetCameraComponent()->SetFieldOfView(P.Fov);
	for (TActorIterator<AMarinaTrain> It(GetWorld()); It; ++It) It->FilmHead = P.Train;
	for (TActorIterator<AMarinaGulls> It(GetWorld()); It; ++It)
		for (int32 i = 0; i < 4; ++i) { const bool bShow = P.Gulls.IsValidIndex(i); It->Direct(i, bShow, bShow ? P.Gulls[i].At : FVector::ZeroVector, bShow ? P.Gulls[i].Turn : FRotator::ZeroRotator, bShow ? P.Gulls[i].Flap : 0.f); }
	if (FilmWait > 0) { --FilmWait; return; }
	if (FilmFrame % FilmEvery == 0)
		FScreenshotRequest::RequestScreenshot(FPaths::Combine(FilmDir, FString::Printf(TEXT("%s_%05d.png"), *P.Shot, FilmFrame / FilmEvery)), false, false);
	++FilmAt; ++FilmFrame;
	if (FilmAt < Film.Num() && Film[FilmAt].Shot != P.Shot)
	{
		UE_LOG(LogMarina, Display, TEXT("FILM %s: %d pictures"), *P.Shot, (FilmFrame + FilmEvery - 1) / FilmEvery);
		FilmFrame = 0; FilmWait = 180;
		if (PC->PlayerCameraManager) PC->PlayerCameraManager->SetGameCameraCutThisFrame();
	}
	if (FilmAt >= Film.Num()) FilmWait = 0;
}
