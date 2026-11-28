# Pendulum model

The runtime simulates one fixed pivot with one or two point masses connected in series. The vertical plane passes through the pivot at constant z. Gravity points along −y. Each angle is absolute, measured in radians from downward toward +x. Angular velocity is in radians per second. Snapshot positions include the pivot and each bob. Angles and velocities use the bob ID as their key.

Rods and ropes both use an ideal, massless link of fixed length. The rope approximation assumes it stays taut. The model neglects air drag, friction, collisions and bob spin. Radius and color affect appearance. The authored parent-to-child XY displacement sets each release angle, and the connection length sets the distance between centres. Coincident XY positions initialize a hanging link.

The single pendulum obeys θ″ = −(g/L) sin θ. For two bobs, the solver integrates the full coupled Lagrange equations. A 240 Hz simulation clock accumulates scaled wall time. Each tick uses fourth-order Runge–Kutta and bisects a step if the estimated energy defect exceeds 10⁻¹² J plus 10⁻⁸ of the current energy. Each frame consumes up to 0.25 s of wall time. Kinetic energy uses both Cartesian bob velocities. Potential energy is relative to the configuration in which all links hang straight down.

Reconciliation preserves the simulated angle and angular velocity of a link when the world, connection, supporting object and bob IDs match. A new link takes its authored angle and starts at rest. Edits to gravity, mass and length take effect immediately and can change the system's energy. Reset uses the latest authored pose. A drag holds the system, projects the pointer onto the link's circle around its current parent, and releases both bobs from rest.

The validator admits gravity from 0 to 100 m/s², link lengths from 0.1 to 5 m, masses from 0.05 to 20 kg, and visual radii from 0.02 to 0.5 m. World coordinates are finite and bounded to ±20 m. These lab-scale limits protect interpretation and interactive rendering; the mathematical solver is tested at the accepted mass/length extremes.
