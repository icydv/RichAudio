# RichAudio sound profile and acoustic fidelity specification

**Profile date: 6 December 2026**

**Status: intended sound and acceptance criteria. This document does not claim that the current build achieves these results.**

[Project overview](../README.md) · [Acoustic design](../ACOUSTIC_DESIGN.md) · [Architecture](../ARCHITECTURE.md) · [Playable pre-alpha](PLAYABLE_PRE_ALPHA.md)

## Contents

- [Purpose and physical-fidelity priorities](#1-purpose-and-authority)
- [Vespucci Boulevard reference experience](#3-primary-reference-experience-vespucci-boulevard)
- [Vehicle voice and operating behaviour](#4-vehicle-voice-character-and-operating-behaviour)
- [Vehicle diversity and compatibility](#5-vehicle-diversity-and-compatibility)
- [Distance and obstruction](#6-distance-travel-time-and-audibility)
- [Reflections, diffusion and decay](#8-reflections-diffusion-absorption-and-natural-decay)
- [Tunnels, cabin perspective and direction](#9-tunnels-and-enclosed-spaces)
- [Externalisation and traffic](#12-externalisation-and-playback-presentation)
- [Acceptance scenarios and evaluation](#14-acceptance-matrix)
- [Rejection criteria and planning distinctions](#16-explicit-rejection-criteria)
- [Requirement summary and technical references](#19-profile-coverage-record)

## 1. Purpose and authority

I want RichAudio to make vehicles feel like physical machines occupying the same world as the listener. A hard-driven car or motorcycle should be heard approaching through the city, develop into a powerful and convincing nearby presence, roar past, and recede naturally into the distance. Its engine, exhaust, mechanical components and surroundings should form one coherent experience.

The sound should be raw, textured, alive and characteristic. A technically elaborate result that sounds robotic, lifeless, artificially polished or detached from the vehicle does not meet this goal.

This profile defines the audible target in detail. It supplements the acoustic design and architecture with perceptual requirements and proposed ways to test them. The playable pre-alpha document continues to define release coverage and practical readiness. A successful listening example is evidence for that example; it does not establish full fleet coverage or release readiness.

The statements below have three different roles:

- **Required listening target:** the experience I want.
- **Engineering interpretation:** a proposed translation of that target into behaviour to investigate or implement. It must not be mistaken for a measured fact about GTA or a predetermined processing recipe.
- **Validation requirement:** the evidence needed to establish that an implementation achieves the target within a declared scope.

No equaliser curve, reverb time, source gain, voice count, CPU percentage, GPU budget or audibility threshold is approved merely because an adjective in this document could suggest it. Those choices require appropriate evidence.

## 2. Creative direction and physical fidelity

### 2.1 The defining character

The intended sound combines:

- Convincing weight and body, especially near powerful engine and exhaust sources.
- Raw combustion texture, exhaust rasp and relevant mechanical detail.
- A strong change in character and energy as a vehicle is driven harder.
- Clear physical position, motion, distance and scale.
- Environmental responses that belong to the actual surroundings.
- Sufficient contrast for civilised traffic, quiet cruising and extreme events to coexist.
- Long-distance presence for suitably loud vehicles, without abrupt range boundaries.
- Continuity through approaching, passing, departing, obstruction, camera movement and vehicle-state changes.

Power should be audible through the character of the sound as well as its level. A deep but empty drone, a loud but thin recording, or a wide but unlocated sound does not satisfy the intended presence.

### 2.2 Heightened character and the later fidelity requirement

I want the underlying vehicle voice enhanced, and I have described the overall experience as slightly heightened reality to keep it interesting. I have also explicitly required that the physics of the sound remain faithful to reality, with sound quality taking priority over reducing hardware overhead.

**Where these preferences conflict, the physical-fidelity requirement takes precedence.**

A working interpretation is to allow deliberate enhancement of the vehicle's emitted character while preserving faithful propagation through the world. That interpretation is not permission to exaggerate travel times, invent reflection paths, ignore obstruction, flatten distance loss or create an arbitrary distant reverb field.

The distinction between source enhancement and propagation must remain explicit. Any artistic source treatment changes the sound being emitted; it must not be described as an exact reconstruction of the original physical vehicle without supporting evidence. Its acceptable extent remains a listening decision.

### 2.3 What “1:1” means as a requirement

My fidelity ambition is physical behaviour that corresponds to the represented source, listener and environment. Known physical effects should not be intentionally replaced by unrelated dramatic effects simply because the substitute is cheaper or initially more impressive.

This is an ambition to validate, not a guarantee of literal equivalence to every real sound field. Available geometry, material data, source recordings, directivity, operating-state information and playback calibration all limit what can be established. Numerical methods also have domains of validity. For example, geometrical ray acoustics has wavelength-related limitations; increasing ray count does not by itself turn it into a complete wave solution. [R2]

Any approximation must therefore identify:

1. The physical behaviour being represented.
2. The inputs that are measured, supplied, inferred or unknown.
3. The conditions in which the approximation is expected to hold.
4. The audible and numerical errors that have actually been checked.
5. The remaining limitation and the evidence needed to reduce it.

An unsupported claim of exactness is not an acceptable substitute for fidelity. Equally, documenting a limitation must not silently redefine the desired end result around that limitation.

### 2.4 Quality and hardware

I am willing to accept greater computational overhead to obtain better sound. Quality improvements should not be rejected merely because a cheaper version exists.

That preference does not mean audible dropouts, unstable playback, freezing, uncontrolled resource growth or excessive unintended latency are acceptable. Continuous real-time playback remains part of sound quality. The supported workload and hardware costs must be measured, and any remaining conflict between fidelity and real-time operation must be stated plainly.

Optimisation should preserve the intended audible result. Quality settings, where appropriate, should describe what actually changes. A distant vehicle must not disappear simply because a cheaper mode silently discards an audible contribution.

## 3. Primary reference experience: Vespucci Boulevard

The central listening example is a powerful car or motorcycle being driven hard along Vespucci Boulevard while the listener watches from the roadside.

### 3.1 First awareness

The vehicle is faintly visible far along the road, or its sound attracts attention before it is visually obvious. The audible impression is distant, muffled, diffuse and affected by the surrounding streets. The vehicle's broad character survives even though close mechanical detail is absent.

I described this distant impression as “almost like it is compressed.” That describes how it feels to listen to. It does not specify a compressor, automatic gain control, codec degradation or reduced dynamic range.

The sound should establish a convincing distant scale. It should not resemble an unchanged close microphone recording with only its volume reduced.

### 3.2 Approach

As the vehicle approaches, it becomes louder, clearer and more physically present. Detail, attack, exhaust texture and body develop continuously. Its movement can be followed through the sound.

The surrounding area increasingly participates in the event. Direct sound and environmental returns develop together, while the vehicle retains a coherent position. A sense of envelopment must not make the source omnipresent or erase its direction.

### 3.3 Close passage

At close range, the vehicle should have a powerful, visceral impact appropriate to its source, modifications and operating state. Engine and exhaust should have substantial body and identifiable texture. The pass-by should communicate movement, proximity and energy.

The desired impression includes the weight associated with feeling a loud vehicle in the chest. Actual bodily vibration depends on the playback system; the audio implementation must not claim that ordinary headphones physically reproduce a real vehicle's chest-pressure field. The goal on each supported output system is convincing perceived scale, weight and attack within that system's capabilities.

### 3.4 Departure

After passing, the source recedes continuously. Its tonal character, directional balance, clarity and level change with its motion and surroundings. The street's indirect contributions can remain noticeable as the direct impression becomes more distant.

The final result should become progressively harder to hear and fade into the existing background. There should be no obvious handoff, range switch or sudden disappearance.

Environmental returns are required where the scene produces them. This example does not establish a universal rule that every distant source must become increasingly reverberant on an empty open plain.

These are broad trends for the reference journey, not a requirement for strictly monotonic loudness or clarity. Source activity, radiation direction and the available paths can produce justified local increases, decreases or rapid changes during approach and departure. Continuity means avoiding artificial switching and unsupported discontinuities; it does not mean smoothing away real transients or forcing the received sound to follow one fixed distance envelope.

## 4. Vehicle voice, character and operating behaviour

### 4.1 Enhance the underlying voice

RichAudio should improve the vehicle's underlying emitted sound as well as how that sound reaches the listener. Source enhancement is an explicit part of the goal.

The treatment should retain recognisable vehicle and sound-mod identity while improving the qualities relevant to that source: body, texture, attack, load response, detail and involvement. A recognisable engine should not become a generic performance-car voice.

Source preservation means preserving meaningful character, not insisting that the final waveform remain unchanged. Conversely, permission to enhance does not approve arbitrary resynthesis, distortion, bass addition or replacement of a custom source.

A source recording can contain useful texture as well as unwanted recording or playback artefacts. Do not equate all roughness with a defect, or all distortion with desirable aggression. Changes should be judged against the actual material and operating behaviour.

### 4.2 Raw texture

The desired character is raw, textured and, for an appropriately powerful vehicle driven hard, slightly violent.

Relevant qualities can include combustion pulses, exhaust rasp, mechanical strain, induction character, variation across operating states and the imperfections already present in suitable source material. Their presence and balance must follow the particular vehicle.

Excessive smoothing that removes the machine's character is unacceptable. So are robotic modulation, repeated loop signatures, grain seams, phasey blending, artificial chorusing, unrelated tonal layers, resampling artefacts and unintended clipping.

Naturalness must not be manufactured by adding arbitrary random pitch changes or noise. Variation should follow the source material, vehicle behaviour or a justified source model.

### 4.3 Nearby engine and exhaust

Standing beside an aggressively revving performance car should reveal the full weight of both engine and exhaust. The bass can be immense where the source supports it, while midrange body, upper-frequency texture and transient attack remain meaningful.

The event should be difficult to overlook because of its physical presence. Simply raising master volume or putting a uniform bass boost over every source is insufficient.

The source must remain located on the vehicle. Environmental participation can surround the listener, but the engine and exhaust must not sound like a broad recording attached to the playback system.

### 4.4 Cruising, throttle and load

Civilised cruising should retain bass and body without being continuously aggressive. Increasing effort should produce an increasingly forceful, defined and alive sound.

A representative example is a car around 100 metres away: gentle driving can register as a faint rumble; hard acceleration should turn that into a recognisable roar when the source and scene support it.

This is a required response to how the vehicle is driven. Its implementation must distinguish accelerator input, engine speed, actual or estimated load, gear, vehicle speed and relevant engine state. They are not interchangeable measurements. A stationary free rev and a loaded acceleration need not emit the same sound simply because their indicated RPM matches.

Pitch change alone is insufficient. Changes in spectral character, transient behaviour, component balance and source energy should contribute where supported. Engine load or calibrated RPM must not be claimed when only an unqualified proxy is available.

### 4.5 Lift-off, gear changes and transitions

Transitions should retain continuity and character through acceleration, steady operation, lift-off, deceleration and gear changes.

The listener should not hear the system switching between unrelated samples or resetting a voice. There should be no unexplained wobble, chopping, sudden timbral discontinuity or pitch behaviour unrelated to the vehicle.

This profile does not prescribe new limiter behaviour, transmission events or other mechanical details that the available source and telemetry cannot support. Missing information should be treated as an implementation problem to resolve, rather than filled with arbitrary sounds.

### 4.6 Exhaust cracks, pops and bangs

Suitable exhaust bangs should be highly audible impulsive events. The intended comparison is gunshots ringing out through several streets: a clear initial event followed by environmental arrivals and decay.

Their occurrence, intensity and character must remain appropriate to the actual vehicle, modifications and driving event. The comparison does not authorise gunshot sample substitution, constant backfiring on every vehicle or fabricated events unrelated to gameplay.

A strong bang should retain contrast against the continuous engine and exhaust. Its direct attack must not be blurred merely to soften the environmental response. Reflections should arrive from plausible directions and persist according to the available paths and losses.

## 5. Vehicle diversity and compatibility

### 5.1 Ordinary stock vehicles

Ordinary unmodified cars should generally remain tame and civilised. They still need credible body, movement and component detail, but should not all acquire the same aggressive exhaust treatment.

A quieter vehicle should remain worthwhile to listen to through its own character. It need not become loud to be improved.

### 5.2 Modified exhausts

A relevant exhaust modification should be able to produce a meaningful change in audible character and projection. A normal car with a suitable exhaust modification can become substantially more expressive.

This must follow a verified source or supported configuration. A model name, cosmetic part or class label alone is not proof of a different acoustic source. Compatibility claims must reflect the actual active sound assignment.

### 5.3 V8s, sports cars and supercars

The intended contrast includes naturally expressive, powerful performance vehicles. Under hard driving, an appropriate V8, sports car or supercar should have a markedly different acoustic presence from an ordinary civilised car.

These are character expectations, not a rule that every V8 or every vehicle carrying a sports-class label must always be loud. Exhaust design, sound source, operating state and modifications still matter.

### 5.4 Electric vehicles

Electric vehicles should retain their own identity. Motor, inverter or drivetrain whine should respond to the available vehicle state and the source model, with an audible relationship to how the vehicle is being driven.

Combustion rumble, exhaust bangs or generic engine aggression should not be imposed on an EV. Other relevant sounds, including tyres, road interaction and mechanical components, remain part of its presence.

### 5.5 Stock and custom sources

Both stock and compatible custom sounds should benefit from the same coherent source-and-world treatment. A custom sound should not silently become the wrong stock voice.

Source selection uncertainty must remain visible during development. Prepared files, matching names or a successful decode do not alone establish what the game currently uses.

This profile refines the listening target; it does not remove the source-selection, compatibility or native-audio recovery requirements in the [playable pre-alpha](PLAYABLE_PRE_ALPHA.md).

### 5.6 Wider vehicle scope

The project continues to cover the whole vehicle sound experience: engine and exhaust, induction and forced induction, transmission and drivetrain, tyres and road contact, horns and alarms, collisions and damage, aerodynamics, suspension, brakes and other relevant mechanical components. Boats and aircraft retain their applicable roles and distinct character.

This profile gives the most detailed listening targets for the road-vehicle situations described here. It does not invent equally detailed approved voicing for every other family. Supporting one successful road vehicle is an intermediate proof, not a reduction of the broader scope.

## 6. Distance, travel time and audibility

### 6.1 Audibility must follow the source and the scene

Sound should carry according to the emitted source, its direction, propagation paths, environmental losses and competing sound.

Distance alone must not select an arbitrary “far” effect, determine a fixed reverb amount or switch an otherwise audible source off. A quiet nearby vehicle and a loud distant motorcycle can contribute very differently to the same scene.

The absence of a conspicuous cutoff does not imply infinite audibility. A source can become inaudible naturally through propagation and masking.

### 6.2 The 500-metre motorcycle case

A motorcycle being driven hard at approximately 500 metres is a representative target. In a suitable setting, it should remain audible with a distant, diffuse and muffled impression, including environmental returns where the surrounding geometry supports them.

This distance is neither a universal guaranteed minimum range nor a maximum audible radius. It should not become a new cutoff. Other vehicles, driving states, environments and background levels can produce different results.

If an implementation cannot deliver this example, determine whether the limiting factor is source energy, source preparation, telemetry, entity streaming, propagation, voice admission, output or an incorrect assumption. Do not make the example pass by inventing sound from an unobserved vehicle or attaching an arbitrary reverb tail.

### 6.3 The reported short-range disappearance

A vehicle apparently becoming quiet at around 40 metres is an unacceptable listening outcome in the situations being described. The approximate distance is a listening observation, not an independently measured renderer limit.

The cause must be established. Possible categories to inspect include source availability, native coexistence, voice selection, source preparation, telemetry validity, path validity, distance presentation and playback continuity. This list is an investigation guide, not a diagnosis.

A fix must address the observed discontinuity without flattening every vehicle's attenuation or creating false persistence.

### 6.4 Physical delay and motion

Sound belongs to the time and place where it was emitted. Moving sources require consistent treatment of emission time, reception time, trajectory and path length. Doppler behaviour must not be applied independently twice by overlapping processing stages. [R5]

Physical propagation delay must be distinguished from unwanted acquisition, queueing, rendering or device latency. Preserving the former does not excuse excessive additional delay.

Already emitted sound and valid environmental returns should not be cut off merely because a vehicle changes state. Equally, disappearing telemetry does not justify continuing a specific engine indefinitely with invented state. Source lifetime and the lifetime of sound already in flight are separate concerns.

### 6.5 Frequency and distance

The audible spectrum should evolve according to the emitted sound and the physical paths. Clarity, body and apparent proximity must not be reduced to one gain slider.

Do not assume that all low frequencies disappear first, that all high frequencies survive an obstruction, or that every distant signal requires the same filter curve. The desired listening descriptions must be interpreted through the actual source and scene.

Ground interaction, atmosphere and motion may matter to a particular validation case. Their effects should be considered within the supported model and its declared assumptions, not guessed from visual weather or added as generic colour.

## 7. Obstruction and sound around buildings

The reference case is a performance vehicle roughly 100 metres away with a large building between source and listener.

In this reference scene, the engine should be barely audible while the exhaust remains relatively loud and recognisable, though somewhat muffled. The overall sound is less immediate and less full-bodied, with reflected and other indirect arrivals dominating the impression. It should sound like a real vehicle elsewhere in the street network.

This is the intended listening target for the representative vehicle and scene. It is not a universal engine/exhaust balance to impose on every obstructed vehicle. The actual source, materials and available paths must determine the physical result.

The earlier description that there might be “more high frequencies than low frequencies” is a perceptual guess, not an approved spectral rule. Barrier diffraction is frequency dependent and can carry lower frequencies further into a shadow region. The final balance still depends on source spectrum, directivity and the available reflected, transmitted and diffracted paths. [R3]

Engineering requirements:

- Distinguish a blocked direct path from the absence of all possible paths.
- Treat transmission, reflection and diffraction as different mechanisms.
- Derive path direction, travel time and losses from a justified representation of the scene.
- Avoid clear direct sound apparently passing through an opaque building without a supported transmission path.
- Avoid complete muting solely because a simple visibility test fails when a supported indirect path exists.
- Let the direct impression open up continuously as the source or listener moves around the obstruction.
- Preserve convincing differences between an open road, a partly obstructed source, a corner and a deeply occluded source.
- Do not invent an indirect path merely to make every hidden vehicle audible.

Partial obstruction and source extent need appropriate treatment where they materially affect the result. A narrow obstacle should not necessarily behave like a whole building. The required accuracy and available geometry determine how that distinction is established.

## 8. Reflections, diffusion, absorption and natural decay

### 8.1 The rejected reflection character

I do not want the world to sound as though each event is being answered by the same hard, repetitive clap in a concrete alley. Reflections should not have a generic robotic, metallic or disconnected repeated-copy quality.

That is a description of the unwanted result. It does not establish that a particular algorithm, surface coefficient or missing feature is its cause.

### 8.2 Natural softness without losing the source

I want the environmental response to have natural softness, distribution and decay. The direct engine or exhaust can remain raw and forceful while its reflected energy evolves through the surrounding scene.

Softness should not be achieved by indiscriminately blurring the entire signal, removing the attack of an exhaust bang or making every environment equally muffled. The source and its environmental returns have different roles.

### 8.3 Distinguish the physical mechanisms

Absorption dissipates acoustic energy within a material; scattering redistributes reflected energy across directions; transmission carries energy through a material or structure. These are different physical behaviours and must not be treated as interchangeable controls. Their effects can depend on frequency. [R1]

Surface roughness, larger geometric irregularities, edges and multiple interactions can affect the response. A flat polygon used to represent a wall does not by itself establish perfectly mirror-like acoustic behaviour. Conversely, visually rough or porous material does not justify arbitrary broadband damping.

Do not assume that every surface is equally porous, rough or absorbent. Retain the meaningful differences between concrete, glass, vegetation, soft furnishings and other represented surfaces. Any mapping from a game material to acoustic behaviour is an input to justify, not a measurement supplied automatically by the label.

### 8.4 Reflection structure and decay

Direct sound, distinct early arrivals and denser later energy should form a coherent response where the geometry supports them. Arrival direction, temporal spacing, frequency changes and decay should be related to the scene.

Sharp individual echoes remain legitimate in a scene that produces them. The rejection is a uniform artificial echo character across situations that should differ. Blanket diffusion that erases valid distinct reflections would also conflict with the fidelity target.

Research on diffuse reflection rendering supports considering more than specular paths and comparing the rendered result with real-room listening evidence. The cited efficient methods are explicitly simplified; they are references for investigation, not pre-approved claims of exactness or required algorithms. [R4]

### 8.5 No generic reverb

An open road, a street between buildings, a tunnel and a cabin must not receive interchangeable reverberation.

A location name or environment category is insufficient justification for a fixed effect. Geometry, openings, materials, source position and listener position must meaningfully determine the resulting field.

“No generic reverb” describes the required result and its relationship to the scene. It does not approve or prohibit an implementation merely because it uses a particular algorithm name. Any selected method must satisfy the physical and listening requirements within its declared limits.

### 8.6 Energy and continuity

Reflected, scattered and transmitted contributions must be accounted for consistently so that the same available energy is not counted repeatedly. Scattering must not become free extra acoustic power.

Changes in geometry, path selection or quality should not produce clicks, metallic sweeps or abrupt tail resets. A valid decay may continue after the source stops or moves. Its extent must remain justified by the model and the source history.

These continuity requirements must not preserve stale or invalid sound indefinitely.

## 9. Tunnels and enclosed spaces

Under hard acceleration in a tunnel, the player's vehicle should become acoustically dominant. The experience should be strongly reverberant and echoing, with the vehicle perceptually prominent within the surrounding returns.

“Front and centre” means the vehicle holds attention and retains definition. It does not require a mono centre-channel signal or a source that stays attached to the camera regardless of physical position.

The car's character must remain audible through the enclosure response. The tunnel should not turn every vehicle into the same low-frequency wash.

Other sounds can become difficult to hear through natural competition with the vehicle. They should not be forcibly muted solely to create tunnel dominance.

The response should change with the actual tunnel, source and listener positions, and openings. Entry and exit should be continuous. The tail should evolve naturally as the vehicle leaves, without an unrelated preset switching on or off.

An enclosure can legitimately produce strong, distinct returns. The requirement for natural diffusion elsewhere does not prohibit the specific echoes a tunnel actually supports.

## 10. Cabin perspective

Switching to an interior view should reveal a different relationship to the vehicle's sound.

The engine should feel clearer and more intimate relative to the exterior exhaust, while still showing appropriate cabin filtering. Transmission and quieter mechanical components should become more noticeable. Their increased prominence can be relative; it does not mean every component must be boosted to an unrealistic absolute level.

A cabin should not be simulated merely by placing a uniform low-pass filter over the complete exterior mix.

The balance should account for the particular vehicle and supported configuration, including relevant body transmission, openings and component positions. Exact window, roof or door behaviour has not been separately tuned by this profile and should not be advertised as validated without evidence.

The source and cabin response must continue to follow the vehicle's activity. Mechanical details should not become unrelated decoration or permanently audible loops.

Camera transitions must not duplicate engine sound, reset its operating state, cause a large unexplained level jump or leave the listener with an inconsistent interior/exterior mixture.

## 11. Component position, exhaust radiation and listener orientation

Engine, intake, exhaust and other relevant components should not be treated as one undifferentiated emitter when their separation materially affects the listening result.

The exhaust should be dominant when the listener is in the appropriate relationship to the outlets and their radiation. Moving around the vehicle should reveal different balances of exhaust, engine and other mechanical components.

In the reference camera-orbit example, facing the relevant outlet arrivals should reveal the exhaust's fullest and most immediate character. Moving or turning away should make the exhaust less immediate and appropriately damped or muffled, allowing engine character to become relatively more noticeable where the scene supports it. This is the desired perceptual contrast; its cause must follow actual source radiation, arrival directions, obstruction and listener rendering rather than a screen-facing gain or filter rule.

Outlet position and orientation should reflect the vehicle, including side-exit or other arrangements where supported. Unknown component locations must not be presented as measured geometry.

Distinguish three operations:

1. **Moving the listener around the car:** changes relative positions, source radiation angles and possible obstruction.
2. **Rotating the listener at a fixed position:** changes how arriving sound is presented to the ears; it does not rotate the vehicle's exhaust radiation pattern.
3. **Moving or rotating the car:** changes its emitters and their relationship to the listener and the world.

A camera orbit may combine position and orientation changes. The implementation must use its actual listener transform consistently.

Whether an outlet is visible on screen is not an acoustic on/off condition. A sound can remain audible behind the listener, outside the image or through a valid indirect route.

Reflections must be allowed to arrive from a different direction from the vehicle. The world should remain spatially coherent as the listener or camera moves.

## 12. Externalisation and playback presentation

I want to hear an actual vehicle occupying the scene, rather than a recording that seems to be playing through the headphones or speakers.

This requires judging perceived location, distance, movement and scale, not only left/right level differences. Source direction and environmental direction should remain compatible with each other.

Headphone and speaker outputs require appropriate presentation for the device. A successful render on one route is not proof that another route sounds right. Headphone externalisation also varies with listener and playback conditions.

Research involving actual head movement supports the importance of world-consistent spatial cues. Ordinary camera movement is not equivalent to tracked physical head movement, and head tracking is not introduced here as a prerequisite. [R6]

Do not assume that applying a generic spatial filter guarantees externalisation. Do not use arbitrary stereo widening as a substitute for a physically located source and an appropriate environmental field.

Playback configuration should be recorded during comparisons so that changes in device, spatial enhancement, output mode or volume are not mistaken for changes in the underlying model. The current primary listening device has not been specified in this profile.

## 13. Traffic, contrast and acoustic dominance

All applicable vehicles should coexist in the soundscape. A louder or more forceful vehicle naturally attracts more attention, while quieter traffic remains part of the scene.

The intended result is not equal loudness for every source, exclusive playback of the loudest vehicle or automatic ducking of everything else.

As a loud vehicle approaches, passes and recedes, quieter details should become more or less noticeable continuously. Their reappearance should not expose abrupt voice-admission or retirement transitions.

Source identity, relative level, spectrum, timing and direction all matter. A busy junction should not become a permanently saturated, undifferentiated roar.

The mix needs enough contrast for ordinary traffic to remain civilised and for hard acceleration or a powerful exhaust bang to stand out. Continuous loudness inflation that removes that contrast conflicts with the target.

If a computational limit affects an audible source, document that limitation and resolve or expose it appropriately. Do not describe resource-driven disappearance as natural masking.

## 14. Acceptance matrix

These are proposed repeatable listening checks derived from the target. They do not claim current success or prescribe a complete test harness. The vehicle, source assignment, listener setup, surroundings and operating sequence must be recorded for each comparison.

| ID | Situation | Required audible result | Clear reasons to reject the result |
| --- | --- | --- | --- |
| SP-01 | A powerful car or bike approaches, passes and departs on Vespucci Boulevard | A complete distant-to-near-to-distant journey: changing clarity, body, scale, direction and scene-supported returns, with continuous onset and disappearance | A close recording merely turned down; sudden range switches; a source that floats with the listener; vehicle character lost in the processing |
| SP-02 | Aggressive revving beside an appropriate performance car | Full engine/exhaust body, meaningful bass, raw texture, clear response and a powerful but located source | Thin loudness; an empty bass layer; sterile sustained tone; distorted output unrelated to the source |
| SP-03 | Gentle cruising followed by hard acceleration at the same observation position | A manageable cruising presence develops into a more defined, energetic and alive source | Only pitch changes; permanently aggressive cruise; abrupt sample switching; accelerator input treated as calibrated engine load without evidence |
| SP-04 | A suitable vehicle is obstructed by a large building at roughly 100 m | Engine barely audible, exhaust still relatively loud but somewhat muffled, reduced overall body and dominant indirect arrivals; direct sound opens appropriately around the corner | Unjustified clear sound through the building; blanket mute; fixed high-pass or low-pass treatment unrelated to the paths; arbitrary reverb |
| SP-05 | A hard-ridden motorcycle at roughly 500 m in a suitable setting | The vehicle remains perceptible with a convincing distant character and any supported environmental returns | A hard radius; close-source texture at low gain; invented source continuation; a fixed reverb effect solely because the distance is large |
| SP-06 | A vehicle crosses the region where premature quieting has been perceived | Continuous source and path behaviour with any loss of audibility explained by the scene and source | A conspicuous disappearance, restart or level step; a new longer cutoff presented as a complete fix |
| SP-07 | Suitable exhaust bangs occur nearby and in the distance | Distinct impulsive presence, appropriate event strength and scene-derived arrivals/decay | Decorative uniform popping; fabricated events; gunshot substitution; the same echo after every event; smeared direct attack |
| SP-08 | Hard acceleration through a tunnel, including entry and exit | The vehicle dominates perceptually, remains identifiable and interacts strongly with the enclosure | Generic tunnel preset; loss of source definition; all other sound forcibly muted; tail abruptly reset at the boundary |
| SP-09 | The same source is compared across materially different spaces | Reflected direction, structure, damping and decay change in ways attributable to the scene | Identical hard clap-like repeats everywhere; equally soft haze everywhere; more reflections counted without a more appropriate audible field |
| SP-10 | Listener moves around the front, sides and outlets of a vehicle | Exhaust dominance at the relevant outlet-facing position, becoming less immediate and appropriately damped elsewhere as engine character can become relatively more apparent; stable physical positions | Screen-visibility gating; exhaust direction tied to camera rotation; unexplained front/rear reversals; abrupt tonal jumps |
| SP-11 | Listener rotates at a fixed position, then separately orbits the vehicle | Orientation and position changes have distinct, consistent effects | Rotating the view changes the vehicle's emitted radiation; the source follows the head or screen; a transition creates a second copy of the voice |
| SP-12 | Exterior and cabin perspectives during the same driving sequence | Appropriate cabin filtering with relatively clearer engine, transmission and quieter mechanical detail | A blanket filter; missing drivetrain character; boosted unrelated loops; inconsistent interior/exterior state |
| SP-13 | Ordinary stock traffic, a modified exhaust vehicle, a performance car and an EV coexist | Each retains its own voice and response; intensity differences remain meaningful | Every vehicle made equally aggressive; class labels overriding the active source; combustion identity imposed on EVs |
| SP-14 | A loud vehicle passes through quieter traffic | The loud source attracts attention while the rest of the scene remains continuous | Exclusive source selection, obvious ducking, sudden re-entry of quieter vehicles or constant mix saturation |
| SP-15 | A liked stock or custom sound is compared before and after source enhancement | Greater involvement, body and texture with recognisable identity | Generic replacement character; excessive polish; arbitrary bass/distortion; correct source selection assumed rather than established |
| SP-16 | Normal driving with repeated source, camera and environment transitions | The intended sound persists without growing artefacts, dropouts or stale voices | Chopping, buffer starvation, delayed state, stuck sound, increasing instability or quality that only survives a short staged clip |

For each case, distinguish an unmet target from an unsupported test condition. A failure should identify what was heard and what evidence is missing; it should not be hidden by declaring a source out of scope after the fact.

## 15. How to establish whether a change is better

### 15.1 Retain a repeatable comparison

Use the same relevant source, driving sequence, listener movement, scene and playback configuration when comparing a specific change. Retain a known previous result.

The primary comparison should preserve the intended source dynamics and propagation. A separate gain-matched comparison can help isolate differences in tone or spatial behaviour. Do not normalise away the very level or distance effect being evaluated.

Judge both the important event and the surrounding ordinary play. A five-second impressive passage must not conceal fatiguing, monotonous or unstable behaviour elsewhere.

### 15.2 Isolate the part that is wrong

Where practical, compare:

- The emitted source before propagation.
- The direct propagated contribution.
- The reflected and other indirect contributions.
- The final spatial output and the actual playback capture.

These are diagnostic views of one system, not separate products. They help distinguish wrong source character from wrong environmental response, spatial presentation or transport.

A distorted or artificial source cannot be made convincing merely by adding more reflections. A good source can also be made implausible by an inappropriate field or playback path.

### 15.3 Use measurements for the claim being made

Numerical checks should address the failure under investigation: source timing and spectrum, path arrival, direction, loss, continuity, effective source identity, stale data, playback gaps or other relevant behaviour.

No universal decibel, decay-time or performance threshold is established by this profile. Derive and document tolerances from the reference situation, the selected model and appropriate evidence.

Physical and perceptual acceptance are both required:

- A plausible listening result does not prove the physical explanation.
- A mathematically consistent model does not prove that the desired listening experience has been achieved.
- A passing offline test does not establish the same behaviour during normal Story Mode driving.
- A prepared sound bank does not establish that its role is heard correctly in game.

Record what actually passed and under which conditions.

### 15.4 Listening feedback remains concrete

Useful feedback should identify the moment and the mismatch: for example, a loaded engine becoming a smooth flat note, an indirect field sounding like repetitive copies, or a source becoming quiet prematurely.

A rejected result should lead to a bounded investigation and another comparable audible result. Increasing technical complexity or producing a longer report does not, by itself, satisfy the listening target.

The existing installation, native-audio recovery, compatibility and stability requirements remain necessary for an eventual playable build.

## 16. Explicit rejection criteria

A result fails this profile if any of the following characterises an intended supported scenario without a justified physical or source-specific reason:

- Robotic, synthetic or lifeless presentation that replaces the vehicle's natural texture.
- Excessively polished engine/exhaust character that removes the raw quality of a suitable source.
- Flat acceleration with little meaningful difference between civilised operation and hard effort.
- Audible loops, phasey transitions, stepping, chopping or unrelated modulation.
- Generic bass enhancement that makes different vehicles alike or obscures their useful detail.
- Source energy represented mainly by increased master loudness.
- A vehicle seeming to play from the playback system rather than occupy a position in the world.
- Hard, repetitive, disconnected reflection copies used as the default sound of varied environments.
- Universal softness that erases valid attacks, material differences and distinct echoes.
- Fixed reverb treatment selected independently of the actual source/listener scene.
- Arbitrary short-range disappearance, source admission clicks or abrupt distant retirement.
- Fictional continuation of a specific vehicle after its state is no longer supportable.
- Sound behaviour controlled by screen visibility rather than the actual listener/source relationship.
- Artificial muting or ducking of quieter traffic to make a louder vehicle dominate.
- Identical voicing or intensity imposed across ordinary stock vehicles, modified vehicles, performance vehicles and EVs.
- More compute producing unstable output rather than a demonstrable fidelity benefit.
- A physical-fidelity claim supported only by terminology, code presence or a test that measures a different property.

This list must not be used to reject a physically appropriate phenomenon simply because it superficially resembles one of these descriptions. A real discrete echo or a naturally smooth vehicle source can be correct in its own context.

## 17. Required distinctions for implementation planning

The implementation plan should keep these questions separate:

| Question | Required distinction |
| --- | --- |
| Does the voice sound right before spatial processing? | Source identity, operating behaviour and enhancement versus propagation |
| Does the field match the surroundings? | Actual paths, materials and supported physical mechanisms versus a generic effect |
| Does the source appear physically located? | Listener transform and output presentation versus emitted source directivity |
| Why did a vehicle become inaudible? | Natural loss/masking versus telemetry, source preparation, voice selection or playback failure |
| Why is the result delayed? | Physical travel time versus unintended processing or transport delay |
| Why is a sound rough? | Desired source texture versus implementation artefacts |
| Why does a high-quality mode cost more? | Demonstrated fidelity improvement versus unmeasured extra work |
| What has been established? | Intended, implemented, offline checked, heard in a defined game scenario and ready for ordinary play |

The first implementation work should be selected from observed mismatches and the actual dependency chain. This profile does not require a rewrite of working components or make a new feature valuable simply because it is acoustically sophisticated.

The reported echo character, premature loss of distant vehicles and source naturalness deserve direct investigation because they undermine the central experience. Their causes must be traced before prescribing a fix.

## 18. Details deliberately left to evidence and tuning

The target is sufficiently defined to plan work. The following details remain subject to evidence and tuning rather than predetermined values:

- The precise amount and method of enhancement for each source family.
- Actual material properties and uncertainty in game-derived geometry.
- The spectral balance of particular obstructed or distant examples.
- The final relative levels of engine, exhaust, transmission and other components.
- Which physical mechanisms are currently represented accurately enough, and where the model must improve.
- Reference recordings, listening hardware and calibration conditions for a particular comparison.
- The achievable workload, resource cost and real-time operating envelope.
- Numerical tolerances justified by specific measurement cases.
- Detailed voicing for vehicle families not covered by these road examples.

These items should be resolved through focused evidence, implementation review and listening comparisons. An unmeasured assumption must not quietly become part of the claimed physical truth.

## 19. Profile coverage record

This table maps the principal listening requirements to the boundaries needed to interpret them accurately. It records targets, not completed features.

| Area | Confirmed target | Important interpretation boundary |
| --- | --- | --- |
| 1. Distant approach and pass-by | The Vespucci journey from muffled distant presence to powerful close passage and natural recession | “Almost compressed” is a perceptual description |
| 2. Adjacent revving | Full body and weight from engine/exhaust, immense appropriate bass and environmental presence | No prescribed universal bass boost |
| 3. Hidden vehicle | Engine barely audible; exhaust still relatively loud but somewhat muffled; indirect sound dominates with less overall body | No blanket rule that obstruction should preserve highs and remove lows |
| 4. Tunnel | Vehicle dominance with substantial reverberation and retained identity | Dominance does not require muting other sources or centring every signal |
| 5. Operating dynamics | Civilised cruise with body; hard effort produces an alive, defined roar | Throttle, load, RPM and speed are distinct |
| 6. Exhaust events | Strong bangs carry and ring through the scene like powerful impulses | No fabricated gunshot substitution or universal backfiring |
| 7. Source enhancement | Improve the underlying voice | Preserve identity and keep the artistic treatment explicit |
| 8. Cabin | More intimate engine and greater noticeability of transmission and quieter components | Relative prominence is not automatic absolute gain |
| 9. Direction | Relevant outlet-facing listening gives exhaust dominance; a less favourable perspective dampens its immediacy and can reveal engine character | Screen visibility is not sound physics |
| 10. Traffic | Coexistence with natural prominence of louder sources | No exclusive loudest-source mix |
| 11. Vehicle variety | Civilised stock cars, expressive appropriate modifications/performance sources and distinct EV behaviour | Vehicle labels alone do not establish acoustics |
| 12. Long range | A hard-ridden bike is perceptible around 500 m in a suitable scene | This is a representative case, not a universal radius |
| 13. Engagement | A slightly heightened experience remains part of the creative target | Physical fidelity takes precedence wherever the goals conflict |
| 14. Texture | Raw, textured and slightly violent where appropriate; excessive polish rejected | Desired roughness must be separated from playback faults |
| 15. Fidelity and rejection | Natural environmental decay, no robotic/generic field, no premature quieting, quality before cheapness | Exactness remains to be demonstrated; cost alone does not establish it |

## 20. Technical references and their limits

These references support the physical distinctions used in this profile. They are not required dependencies, proof of GTA's actual acoustic properties, or endorsements of a specific implementation.

**[R1] Valve — Steam Audio Material documentation.** Distinguishes frequency-dependent absorption and transmission from scattering. Its built-in materials and simplified band representation are not calibration data for the game or a prescribed fidelity ceiling.
[Material documentation](https://valvesoftware.github.io/steam-audio/doc/unreal/material.html)

**[R2] COMSOL — The Ray Acoustics Interface.** Describes the wavelength-related domain of geometrical ray acoustics and boundary behaviours. Used to make modelling assumptions explicit, not to select an engine.
[Ray acoustics documentation](https://doc.comsol.com/6.3/doc/com.comsol.help.aco/aco_ug_geometrical_aco.11.02.html)

**[R3] Federal Highway Administration — Noise Barrier Design Handbook, Acoustical Considerations.** Explains diffraction and frequency-dependent barrier behaviour. Its highway configurations must not be treated as universal models of all urban vehicle paths.
[Acoustical considerations](https://www.fhwa.dot.gov/ENVIRONMENT/noise/noise_barriers/design_construction/design/design03.cfm)

**[R4] Ewert, Gößling, Buttler, van de Par and Hu — Computationally-efficient and perceptually-motivated rendering of diffuse reflections in room acoustics simulation, Forum Acusticum 2023.** Discusses diffuse reflection rendering and comparison with recordings. Its simplified method is not a claim of exact physical reproduction.
[Conference paper](https://dael.euracoustics.org/confs/landing_pages/fa2023/001169.html) · [DOI](https://doi.org/10.61782/fa.2023.1169)

**[R5] Forssén — A technical note on modelling the effect of source motion on amplitude and Doppler shift using resampling, Chalmers University of Technology, 2023.** Supports the distinction between emission and reception time and the effects of motion. Its subsonic monopole model is not a universal vehicle directivity or amplitude recipe.
[Technical report](https://research.chalmers.se/publication/538457/file/538457_Fulltext.pdf)

**[R6] Brimijoin, Boyd and Akeroyd — The Contribution of Head Movement to the Externalization and Internalization of Sounds, PLOS ONE, 2013.** Supports attention to world-consistent cues and perceived external location. It studies actual head movement; camera movement alone must not be claimed to reproduce that experimental condition.
[Research paper](https://doi.org/10.1371/journal.pone.0083068)
