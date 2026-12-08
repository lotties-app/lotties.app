using System;
using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Lotties.Infrastructure.Persistence.Migrations
{
    /// <inheritdoc />
    public partial class AddVoicePhrases : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.CreateTable(
                name: "voice_phrase_changes",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    actor_user_id = table.Column<Guid>(type: "uuid", nullable: true),
                    action = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    entry_id = table.Column<Guid>(type: "uuid", nullable: true),
                    version = table.Column<int>(type: "integer", nullable: true),
                    before = table.Column<string>(type: "jsonb", nullable: true),
                    after = table.Column<string>(type: "jsonb", nullable: true)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_voice_phrase_changes", x => x.id);
                    table.ForeignKey(
                        name: "fk_voice_phrase_changes_users_actor_user_id",
                        column: x => x.actor_user_id,
                        principalTable: "users",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateTable(
                name: "voice_phrase_entries",
                columns: table => new
                {
                    id = table.Column<Guid>(type: "uuid", nullable: false),
                    language = table.Column<string>(type: "character varying(16)", maxLength: 16, nullable: false),
                    phrase = table.Column<string>(type: "character varying(240)", maxLength: 240, nullable: false),
                    phrase_key = table.Column<string>(type: "character varying(240)", maxLength: 240, nullable: false),
                    intent = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    slots = table.Column<string>(type: "jsonb", nullable: false),
                    trusted = table.Column<bool>(type: "boolean", nullable: false),
                    created_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    updated_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    version = table.Column<int>(type: "integer", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_voice_phrase_entries", x => x.id);
                });

            migrationBuilder.CreateTable(
                name: "voice_phrase_versions",
                columns: table => new
                {
                    version = table.Column<int>(type: "integer", nullable: false),
                    schema = table.Column<int>(type: "integer", nullable: false),
                    document = table.Column<string>(type: "text", nullable: false),
                    sha256 = table.Column<string>(type: "character varying(64)", maxLength: 64, nullable: false),
                    entry_count = table.Column<int>(type: "integer", nullable: false),
                    published_at = table.Column<DateTimeOffset>(type: "timestamp with time zone", nullable: false),
                    published_by_user_id = table.Column<Guid>(type: "uuid", nullable: true),
                    republished_from = table.Column<int>(type: "integer", nullable: true),
                    checks = table.Column<string>(type: "jsonb", nullable: false)
                },
                constraints: table =>
                {
                    table.PrimaryKey("pk_voice_phrase_versions", x => x.version);
                    table.ForeignKey(
                        name: "fk_voice_phrase_versions_users_published_by_user_id",
                        column: x => x.published_by_user_id,
                        principalTable: "users",
                        principalColumn: "id",
                        onDelete: ReferentialAction.Restrict);
                });

            migrationBuilder.CreateIndex(
                name: "ix_voice_phrase_changes_actor_user_id",
                table: "voice_phrase_changes",
                column: "actor_user_id");

            migrationBuilder.CreateIndex(
                name: "ix_voice_phrase_changes_at",
                table: "voice_phrase_changes",
                column: "at");

            migrationBuilder.CreateIndex(
                name: "ix_voice_phrase_entries_language_phrase_key",
                table: "voice_phrase_entries",
                columns: new[] { "language", "phrase_key" },
                unique: true);

            migrationBuilder.CreateIndex(
                name: "ix_voice_phrase_versions_published_by_user_id",
                table: "voice_phrase_versions",
                column: "published_by_user_id");
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropTable(
                name: "voice_phrase_changes");

            migrationBuilder.DropTable(
                name: "voice_phrase_entries");

            migrationBuilder.DropTable(
                name: "voice_phrase_versions");
        }
    }
}
