// Original read-only normalization adapter for the user's existing CodeWalker dev46.
// No vendor source is copied and no archive/file write API is called here.
using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;
using System.Web.Script.Serialization;
using CodeWalker.GameFiles;
using SharpDX;

namespace RichAudio.World
{
    public static class CodeWalkerCollisionAdapter
    {
        private static double[] Vector(Vector3 v) { return new[] { (double)v.X, (double)v.Y, (double)v.Z }; }
        // Authored fixtures exercise this installed DLL's real geometry and placement APIs.
        // They are not an observed map/entity match and contain no extracted game geometry.
        public static string AuthoredOracleFixtures()
        {
            var geometry = new BoundGeometry { Vertices = new[] { new Vector3(3,4,5), new Vector3(4,7,10), new Vector3(5,8,6), new Vector3(6,5,9) },
                CenterGeom = new Vector3(10,2,-3), Transform = Matrix.RotationZ(0.5f) * Matrix.Translation(100,20,30),
                Materials = new[] { new BoundMaterial_s { Data1 = 0x80000007u, Data2 = 65536u } }, PolygonMaterialIndices = new byte[] { 0 } };
            var box = new BoundPolygonBox { boxIndex1 = 0, boxIndex2 = 1, boxIndex3 = 2, boxIndex4 = 3, Owner = geometry };
            geometry.Polygons = new BoundPolygon[] { box };
            var serializer = new JavaScriptSerializer { MaxJsonLength = 268435456 };
            var collision = serializer.DeserializeObject(Normalize(geometry, "authored.rpf", "authored.ybn", new string('a',64), 0));
            var placements = new List<object>();
            var nearUnit = Quaternion.RotationAxis(Vector3.UnitZ, (float)Math.PI / 2);
            nearUnit = new Quaternion(nearUnit.X * 1.0004f, nearUnit.Y * 1.0004f, nearUnit.Z * 1.0004f, nearUnit.W * 1.0004f);
            var rotations = new[] { Quaternion.Identity, Quaternion.RotationAxis(Vector3.UnitZ, (float)Math.PI / 2), Quaternion.RotationAxis(Vector3.Normalize(new Vector3(1,2,3)), 0.7f), nearUnit };
            for (int i = 0; i < rotations.Length; i++)
            {
                var q = rotations[i];
                var def = new CEntityDef { position = new Vector3(100,200,-30), rotation = new Vector4(q.X,q.Y,q.Z,q.W), scaleXY = i == 2 ? -2 : 2, scaleZ = 3 };
                var entity = new YmapEntityDef(null, i, ref def);
                var transform = Matrix.Transformation(Vector3.Zero, Quaternion.Identity, entity.Scale, Vector3.Zero, entity.Orientation, entity.Position);
                var point = i == 3 ? new Vector3(1000,300,-150) : new Vector3(2,3,4);
                placements.Add(new { kind = "CEntityDef", id = "authored-" + i, position = Vector(def.position), rotation = new[] { (double)q.X, q.Y, q.Z, q.W },
                    scaleXY = (double)def.scaleXY, scaleZ = (double)def.scaleZ, point = Vector(point), expectedWorld = Vector(Vector3.TransformCoordinate(point, transform)) });
            }
            return serializer.Serialize(new { schema = 1, evidence = "authored-local-CodeWalker-api-fixtures", collision, boxDiagonalInParent = new[] { Vector(box.Vertex1), Vector(box.Vertex2), Vector(box.Vertex3), Vector(box.Vertex4) }, placements });
        }
        public static string Normalize(Bounds root, string archive, string entry, string hash, int bytes)
        {
            if (root == null) throw new InvalidOperationException("YBN bounds missing");
            var json = new StringBuilder();
            // Preserve the serializer's property order and numeric formatting.
            // The normalized bytes are bound into the downstream cache index.
            json.Append("{\"schema\":1,\"kind\":\"CodeWalkerYbnMesh\",\"source\":{\"archive\":");
            String(json, archive).Append(",\"entry\":");
            String(json, entry).Append(",\"sha256\":");
            String(json, hash).Append(",\"bytes\":");
            Integer(json, bytes).Append(",\"coordinateSpace\":\"resource-root\",\"placement\":\"unresolved-static-vs-archetype-local\",");
            json.Append("\"transformConvention\":\"SharpDX-row-vector-leaf-to-root-center-before-transform\",");
            json.Append("\"parser\":\"existing-trusted-local-CodeWalker-dev46\",\"worldPlacementVerified\":false},\"nodes\":[");
            int nodes = 0;
            long vertices = 0, polygons = 0;
            Visit(root, null, "root", 0, json, ref nodes, ref vertices, ref polygons);
            json.Append("]}");
            if (json.Length > 268435456) throw new InvalidOperationException("Normalized resource exceeds character limit.");
            return json.ToString();
        }

        [ThreadStatic]
        private static JavaScriptSerializer stringSerializer;

        private static StringBuilder String(StringBuilder json, string value)
        {
            var serializer = stringSerializer ?? (stringSerializer = new JavaScriptSerializer());
            return json.Append(serializer.Serialize(value));
        }

        private static StringBuilder Integer(StringBuilder json, long value)
        {
            return json.Append(value.ToString(CultureInfo.InvariantCulture));
        }

        private static StringBuilder Number(StringBuilder json, double value)
        {
            return json.Append(value.ToString("R", CultureInfo.InvariantCulture));
        }

        private static StringBuilder WriteVector(StringBuilder json, Vector3 v)
        {
            Number(json.Append('['), v.X).Append(',');
            Number(json, v.Y).Append(',');
            return Number(json, v.Z).Append(']');
        }

        private static void WriteGeometry(StringBuilder json, BoundGeometry geometry)
        {
            var vertices = geometry == null ? null : geometry.Vertices;
            var polygons = geometry == null ? null : geometry.Polygons;
            var materials = geometry == null ? null : geometry.Materials;
            json.Append(",\"vertices\":[");
            if (vertices != null) for (int i = 0; i < vertices.Length; i++)
            {
                if (i != 0) json.Append(',');
                WriteVector(json, vertices[i]);
            }
            json.Append("],\"polygons\":[");
            if (polygons != null) for (int i = 0; i < polygons.Length; i++)
            {
                if (i != 0) json.Append(',');
                var p = polygons[i];
                var triangle = p as BoundPolygonTriangle;
                var box = p as BoundPolygonBox;
                var sphere = p as BoundPolygonSphere;
                var capsule = p as BoundPolygonCapsule;
                var cylinder = p as BoundPolygonCylinder;
                int slot = -1;
                if (geometry.PolygonMaterialIndices != null && i < geometry.PolygonMaterialIndices.Length) slot = geometry.PolygonMaterialIndices[i];
                if ((triangle != null || box != null) && (slot < 0 || materials == null || slot >= materials.Length)) throw new InvalidOperationException("Surface material reference missing");
                if (triangle != null) json.Append("{\"family\":\"Triangle\"");
                else String(json.Append("{\"family\":"), p == null ? "NullPolygon" : p.Type.ToString());
                json.Append(",\"indices\":[");
                var indices = p == null ? null : p.VertexIndices;
                if (indices != null) for (int j = 0; j < indices.Length; j++)
                {
                    if (j != 0) json.Append(',');
                    Integer(json, indices[j]);
                }
                Integer(json.Append("],\"materialSlot\":"), slot);
                Number(json.Append(",\"radius\":"), sphere != null ? (double)sphere.sphereRadius : capsule != null ? (double)capsule.capsuleRadius : cylinder != null ? (double)cylinder.cylinderRadius : 0).Append('}');
            }
            json.Append("],\"materials\":[");
            if (materials != null) for (int i = 0; i < materials.Length; i++)
            {
                if (i != 0) json.Append(',');
                var material = materials[i];
                Integer(json.Append("{\"type\":"), material.Data1 & 255u);
                Integer(json.Append(",\"data1\":"), material.Data1);
                Integer(json.Append(",\"data2\":"), material.Data2).Append('}');
            }
            json.Append("],\"oracleSamples\":[");
            if (vertices != null) for (int i = 0; i < Math.Min(8, vertices.Length); i++)
            {
                if (i != 0) json.Append(',');
                int vi = (int)((long)i * (vertices.Length - 1) / Math.Max(1, Math.Min(8, vertices.Length) - 1));
                Integer(json.Append("{\"index\":"), vi);
                WriteVector(json.Append(",\"positionInParent\":"), geometry.GetVertexPos(vi)).Append('}');
            }
            json.Append(']');
        }

        private static void Visit(Bounds bound, string parent, string transformSource, int depth,
            StringBuilder json, ref int nodes, ref long totalVertices, ref long totalPolygons)
        {
            if (depth > 63 || nodes >= 65536) throw new InvalidOperationException("Bounds tree limit");
            if (nodes != 0) json.Append(',');
            string id = "n" + nodes.ToString(CultureInfo.InvariantCulture);
            nodes++;
            var geometry = bound as BoundGeometry;
            var composite = bound as BoundComposite;
            if (geometry != null)
            {
                totalVertices += geometry.Vertices == null ? 0 : geometry.Vertices.Length;
                totalPolygons += geometry.Polygons == null ? 0 : geometry.Polygons.Length;
                if (totalVertices > 2000000 || totalPolygons > 2000000) throw new InvalidOperationException("Geometry count limit");
            }
            String(json.Append("{\"id\":"), id);
            String(json.Append(",\"parent\":"), parent);
            String(json.Append(",\"type\":"), bound.GetType().Name);
            json.Append(",\"transform\":[");
            var transform = bound.Transform.ToArray();
            for (int i = 0; i < transform.Length; i++)
            {
                if (i != 0) json.Append(',');
                Number(json, transform[i]);
            }
            String(json.Append("],\"transformSource\":"), transformSource);
            WriteVector(json.Append(",\"center\":"), geometry == null ? Vector3.Zero : geometry.CenterGeom);
            WriteGeometry(json, geometry);
            json.Append(",\"unsupportedBound\":").Append(geometry == null && composite == null ? "true" : "false");
            WriteVector(json.Append(",\"declaredBounds\":{\"min\":"), bound.BoxMin);
            WriteVector(json.Append(",\"max\":"), bound.BoxMax).Append("}}");
            if (json.Length > 268435456) throw new InvalidOperationException("Normalized resource exceeds character limit.");
            if (composite == null || composite.Children == null || composite.Children.data_items == null) return;
            var children = composite.Children.data_items;
            var transforms = composite.ChildrenTransformation1 ?? composite.ChildrenTransformation2;
            for (int i = 0; i < children.Length; i++)
            {
                var child = children[i];
                if (child == null) throw new InvalidOperationException("Null collision child prevents complete traversal");
                Matrix expected = transforms != null && i < transforms.Length ? transforms[i].ToMatrix() : Matrix.Identity;
                if (!expected.Equals(child.Transform)) throw new InvalidOperationException("Parser child transform mismatch");
                string basis = transforms == null || i >= transforms.Length ? "parser-identity-fallback" :
                    (composite.ChildrenTransformation1 != null ? "ChildrenTransformation1" : "ChildrenTransformation2");
                Visit(child, id, basis, depth + 1, json, ref nodes, ref totalVertices, ref totalPolygons);
            }
        }
    }
}
