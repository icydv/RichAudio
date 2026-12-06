# RichAudio playable pre-alpha

The deliverable is an installable RichAudio build for GTA V Enhanced Story Mode on PC. A tester should be able to install it, run **Set up RichAudio** from F10, and go for a normal drive. The package should identify the supported game build and ScriptHookVDotNet Enhanced prerequisites and include short setup, uninstall and feedback instructions.

## What the drive should sound like

The [sound profile](SOUND_PROFILE.md) expands this goal into vehicle character, physical behaviour and repeatable listening criteria. Its targets are not claims that the current build already meets them.

I want to hear a vehicle on the next street before I see it. As it turns the corner, the direct sound opens up. As it passes and goes away, its sound recedes naturally. An open road, a street lined with buildings and a tunnel should each sound different because of the space around the listener and the vehicle.

RichAudio should start from each vehicle's own sounds and calculate what reaches the listener as the world moves. Distance, travel time, obstruction, reflections and sound travelling around edges come from the source, listener and surrounding geometry. A preset echo or reverb picked for the area does not meet the goal.

## What has to work

| Area | Acceptance |
| --- | --- |
| Stock fleet | Every stock vehicle on the supported build is covered in each applicable player and traffic role. Keep a coverage list by model and role. A prepared sound or a vehicle using GTA fallback is still an open coverage item until RichAudio plays the applicable sound in the game. |
| Vehicle character | Cars, motorcycles, trucks, boats and aircraft retain their different character and dynamics. Engine and exhaust are the core of the road-vehicle sound. Tyres, horn, intake, turbo, mechanical cues, propellers and rotors must stay recognisable where applicable. Cues GTA still owns must keep working during RichAudio playback. |
| Free driving | Testers can change vehicles, choose their own route and encounter ordinary traffic. Verify the packaged build on several real routes, including open road, an obstructed street approach and a covered space. A corner test with one known vehicle helps prove the integration. Fleet coverage and normal driving decide readiness. |
| Setup and refresh | F10 prepares the acoustic map and sound library from the player's own installation. Refresh reuses valid work and updates what changed. Interrupted setup can resume. The distributed package contains the mod and its setup code. Game-derived sounds and geometry are prepared locally. |
| Sound mods | Where the active sound can be verified, **Follow GTA's sounds** uses the sound selected by the game. **Process stock sounds only** leaves custom sound assignments with GTA. Show which configurations have been tested. If the selected source is uncertain, leave that vehicle with GTA and show the reason. |
| Playback and recovery | F10 says when RichAudio is active and why a vehicle is on fallback. Traffic starts and passes without obvious gaps or late sound. Disabling RichAudio or losing its host or controller leaves the affected vehicle with working GTA audio and preserves other vehicles' audio. Uninstall cleanly removes the package. |

## When the build is ready for testers

- The exact package installs and sets up on the supported configuration and has a verified uninstall path.
- The coverage list accounts for the full stock fleet and its applicable roles. Real Story Mode drives confirm that the packaged mod is active, that the surroundings change what the listener hears, and that other vehicle cues keep working.
- The supported traffic workload passes its playback timing and continuity checks. Test disabling RichAudio and recovering after host or controller failure on the same packaged build.
- The feedback guide tells testers what to listen for, how to tell whether RichAudio is active, and how to report the vehicle, location and behaviour they heard.

The pre-alpha can have a basic menu, rough edges in the mix and bugs for testers to report. Its purpose is to get the core driving experience into their hands and use their feedback to improve it. Offline replays are useful for testing individual changes. The readiness decision comes from the actual packaged mod and real drives.
