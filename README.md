# Newey: An Algorithmically-Assisted Editor for High-Quality Fully Labelled Transit Map Layouts

<p align="center">
  <img src="newey-examples/berlin.png" alt="Newey teaser" width="48%"/>
  <img src="newey-examples/wien.png" alt="Newey teaser" width="48%"/>
  <img src="newey-examples/london.png" alt="Newey teaser" width="100%"/>
</p>

*Figure 1: A labelled octolinear schematic transit map of the Berlin U-bahn, Viena Metro and London Underground created fully within Newey.*

-------


Watch the demo video [here](https://youtu.be/BFAp0zJtHbo)

**Abstract**

Transit maps visualize geospatial graphs such as metro-, tram- and bus-networks, and are canonically schematized using octolinear layouts. Recently, Van Dijk and Terziadis released a graphical user interface for schematic transit map design that provides the user with a compelling set of algorithmically-assisted interactions based on *port assignments* -- solving or sidestepping the issues of computational complexity and formalization by including a human in the loop. As is often the case for automated transit map design systems, the editor focuses solely on the graph layout problem without considering the need to actually label the stations. In this paper we describe a significantly more capable editor that increases usability and practical relevance in two ways. First, we demonstrate that labeling can be seamlessly integrated in the existing port assignment framework, with efficient and meaningful algorithmic assistance. Secondly, we introduce various novel ways of interacting with the port assignment, providing several intuitive user interactions within the framework (for example: dragging nodes, and scaling and pivoting selections).

# Running

Newey runs entirely in the browser; the optimisation problems are solved locally with
[HiGHS](https://highs.dev) compiled to WebAssembly. With Node.js installed:

```bash
npm install
npm run dev       # development server at http://localhost:5173
npm run build     # static site in dist/ (serve it from any web server)
npm test          # unit tests and solver pipeline tests
```

## Code overview

| Path | Contents |
| --- | --- |
| `src/model/` | Network, ports, labels, groups and the editing operations |
| `src/solve/` | Port assignment (rounding, matching, ILP), layout LP, label-overlap ILP, HiGHS wrapper |
| `src/io/` | Loom GeoJSON, `.newey` project files (also reads files from the Python version), GraphML |
| `src/ui/` | Editor state and undo history, canvas rendering and interaction, sidebar |

# Usage

When starting the application, you are presented with a schematic version of the Vienna metro map. This initial layout has already been generated using both the port-assignment ILP and the layout LP, with default parameters set to, Horizontal label weight: 5% and Consistency weight: 10%. 

From this starting point, the user can pan and zoom across the canvas to explore the network. Zooming can be performed by scrolling the mouse wheel or by pinching on a touchpad. Panning is possible by pressing and holding the middle mouse button, by holding space while dragging, or by using a two-finger gesture on the touchpad. The network can also be edited interactively in several ways. For example, users can drag and drop nodes to reposition them or manipulate an entire degree-2 string at once. Additional options are available in the left-side menu and the group context menus, both of which are explained in the sections below. A different file can be opened through the File menu (which also lists the bundled examples) or by dropping it onto the window.

--------

# Left Menu
## Selection Tools

The rectangle, lasso, and brush tools can be used to select groups of stations. Once a group is selected, an interactive group menu appears directly in the canvas (see *Group Menu* below).

## Current Groups

This panel displays all currently defined groups in the network. When loading a new GeoJSON file, all metro lines contained in the data are automatically added as groups. Groups are saved with the project.

Clicking a group:
* highlights it in the canvas
* reveals its current parameter settings
* allows interactive parameter manipulation on the group

## Add Group

When a group is selected, pressing 'Add Group' opens a dialog to create and name a new group. The group is then added to the group list for later reuse.

## Apply Globally

Runs the port-assignment ILP and layout LP on all **unlocked** parts of the network using the currently selected global parameters.

This button is also used after loading a new GeoJSON file to generate an initial schematic layout from the geographic data.

## Fix Label Overlap

Runs the post-processing label overlap ILP. This can be used after layout generation if label overlaps are still present. Overlaps are minimised rather than forbidden, so it always produces the best placement it can and reports how many overlaps remain.

## Port Assignment Section

Contains sliders and settings for global port-assignment behaviour, including:

* bend penalty
* labeling preference
* port-assignment solving strategies

Different solving strategies can be selected here. The default **Global** method is recommended in most cases. However, for some datasets (e.g., London Underground data), it may become infeasible, in which case the 'matching' method can be used instead.

## Layout Section

Contains global layout controls such as:

* minimum edge length
* label distance

Changes are applied interactively. Changing the minimum edge length resets custom edge lengths (set with the group resize handle or the port context menu).

## View Section

Contains viewport and visualization settings, including:

* toggling the original geographic layout in the background
* zoom-to-fit functionality

--------

# Group Menu

When a group is selected, several interactive controls appear directly on the canvas.

![Group menu](assets/groups_interface.png)

## Green Pivot Handles (A)

Groups can be pivoted around edge stations inside the group. An edge station is a station connected to nodes outside the group. For each outgoing connection, a green pivot handle appears along the edge direction. Dragging one of these handles rotates the entire group around the corresponding edge station.

## Red Move Handle (B)

The red handle at the center of the group allows the entire group to be moved relative to the surrounding network while preserving its internal structure. The handle must be dragged to activate the movement.

## Blue Lock Button (C)

Locks the current port assignment of the group.

The edge ports of locked stations are kept by every port assignment method; their labels can still move.

## Blue Label Radial Menu (D)

Clicking the label button recomputes the labeling for the selected group using its current labeling parameters.

The surrounding radial buttons can be used to force all labels in the group toward a specific direction.

## Blue Straighten / Circularise Button (E)

Depending on the structure of the group:

* line-like groups expose a **straighten** button,
* circular groups expose a **circularise** button.

The straighten operation aligns internal connections into a straighter configuration, while the circularise operation attempts to reshape the group into a circular structure through port reassignment.

## Blue Resize Handle (F)

Dragging the resize handle away from the group (up and outwards) scales its edges up; dragging it towards the group scales them down. The scale is proportional to how far you drag.

-----------

# File menu and shortcuts

* **Open** (`Ctrl/Cmd + O`): Loom GeoJSON networks (`.json`), Newey projects (`.newey`, also `.mooey` files from the Python version) and GraphML.
* **Examples**: the networks in `loom-examples/` and the finished layouts in `newey-examples/`.
* **Save project** (`Ctrl/Cmd + S`): downloads a `.newey` file (layout, groups and settings).
* **Export PNG** (`Ctrl/Cmd + P`): the whole map as a high-resolution image.
* **Export Loom GeoJSON**: the schematic layout in Loom's input format, for rendering with `loom | transitmap`.
* **Undo / Redo**: `Ctrl/Cmd + Z` and `Shift + Ctrl/Cmd + Z`.
* **Escape** clears the current selection.

# Station and port interactions

Hovering a station shows its eight ports. Drag from an occupied port (an edge or the label) to a free port to reassign it (hold `Shift` to reassign only this end of an edge). Drag a label to move it around its station; with a label selected, the two bars above and below the station centre it horizontally. Dragging a station pulls the lines through it towards the mouse. Double-clicking a port straightens the line from there. Right-click a port for straighten / evict / edge length, or a station for lock / smoothen / centre label. `Shift` + selection toggles the locks of the selected stations.
